use crate::fit_codec::TrackPoint;
use serde::Deserialize;

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct PrivacyZone {
    pub lat: f64,
    pub lon: f64,
    pub radius_m: f64,
}

/// Great-circle distance in metres between two latitude/longitude pairs in degrees.
pub fn haversine_m(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let a = ((lat2 - lat1).to_radians() / 2.).sin().powi(2)
        + lat1.to_radians().cos()
            * lat2.to_radians().cos()
            * ((lon2 - lon1).to_radians() / 2.).sin().powi(2);
    12_742_000. * a.clamp(0., 1.).sqrt().asin()
}

/// Return points outside every open privacy disk in input order. With zones present,
/// omit unlocated points as their position cannot be verified for publication.
pub fn clip_track_points(points: &[TrackPoint], zones: &[PrivacyZone]) -> Vec<TrackPoint> {
    points
        .iter()
        .filter(|p| {
            zones.is_empty()
                || p.lat.zip(p.lon).is_some_and(|(lat, lon)| {
                    zones
                        .iter()
                        .all(|z| haversine_m(lat, lon, z.lat, z.lon) >= z.radius_m)
                })
        })
        .cloned()
        .collect()
}
