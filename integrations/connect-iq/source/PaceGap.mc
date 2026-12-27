// SPDX-License-Identifier: AGPL-3.0-only
import Toybox.Application;
import Toybox.Lang;
import Toybox.Math;
import Toybox.WatchUi;

class PaceGapApp extends Application.AppBase {
    function initialize() {
        AppBase.initialize();
    }

    function getInitialView() {
        return [new PaceGapField()];
    }
}

class PaceGapField extends WatchUi.SimpleDataField {
    function initialize() {
        SimpleDataField.initialize();
        label = WatchUi.loadResource(Rez.Strings.Gap) as Lang.String;
    }

    function compute(info) {
        var pace = Application.Properties.getValue("TargetPace");
        return paceGap(info.elapsedDistance, info.elapsedTime, pace);
    }
}

// Meters times seconds/km gives target milliseconds at the current distance.
// Convert before multiplying to avoid integer overflow on long activities.
function paceGap(meters, elapsedMs, secondsPerKm) {
    if (meters == null || elapsedMs == null || secondsPerKm == null) {
        return "--";
    }
    if (meters < 0 || elapsedMs < 0 || !(secondsPerKm instanceof Lang.Number)
        || secondsPerKm < 60 || secondsPerKm > 3600) {
        return "--";
    }
    var expectedMs = meters.toDouble() * secondsPerKm;
    var delta = (elapsedMs.toDouble() - expectedMs) / 1000.0;
    var rounded = Math.floor(delta.abs() + 0.5).toNumber();
    if (rounded == 0) {
        return "0";
    }
    return (delta > 0 ? "+" : "-") + rounded.toString();
}
