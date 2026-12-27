# EH Pace Gap · Connect IQ source preview

[Русский](README.ru.md)

**Source only.** This independent Monkey C data field targets the Forerunner 255 Music (`fr255m`). It has not been compiled, run in the simulator or tested on a watch. There is no installable binary or store listing.

Set **Target pace** in seconds per kilometre. The example default is 300 (5:00/km), with a supported range of 60–3600 whole seconds. The field shows elapsed seconds minus target seconds at the distance already covered. It uses elapsed time, including pauses. A positive result means behind schedule. Negative means ahead. Values round to the nearest second with ties away from zero. Missing distance, elapsed time or target displays `--`.

| Distance | Elapsed time | Target | Gap (s) |
| --- | --- | --- | --- |
| 1 km | 5:12 | 5:00/km | +12 |
| 1 km | 4:50 | 5:00/km | −10 |
| 2.5 km | 15:00 | 6:00/km | 0 |
| missing | 5:00 | 5:00/km | -- |

## Verify the preview

1. Run `python3 integrations/connect-iq/test_source.py` from the repository root. This checks XML resources, settings and expected results in the test vectors with independent decimal arithmetic. It does not execute Monkey C.
2. Only in an existing, separately authorized Connect IQ environment, open this folder as a Monkey C project and select `fr255m`. Run the unit tests in `source/PaceGapTest.mc` using the simulator's test mode. Check the field label in English and Russian. Try the examples above, changing the target to 360 for the third row. Verify a paused timer and unavailable distance.
3. Report the compiler version, device and results before claiming compatibility. Keep SDK files and signing material outside the repository.

## Scope and licensing

Original source and vector icon under [AGPL-3.0-only](../../LICENSE). The implementation references documented platform APIs. It bundles no Garmin SDK, samples, logos, FIT library or proprietary code. No permissions are requested. The field reads activity values supplied by the host and one pace setting. It does not record, upload or export activity data. Garmin's terms apply separately to its tools and distribution channels. Binary distribution and store terms have not been evaluated for this preview.

[Activity.Info](https://developer.garmin.com/connect-iq/api-docs/Toybox/Activity/Info.html) · [SimpleDataField](https://developer.garmin.com/connect-iq/api-docs/Toybox/WatchUi/SimpleDataField.html) · [Properties](https://developer.garmin.com/connect-iq/api-docs/Toybox/Application/Properties.html) · [Unit tests](https://developer.garmin.com/connect-iq/api-docs/Toybox/Test.html) · [Device](https://developer.garmin.com/connect-iq/device-reference/fr255m/) · [Developer agreement](https://developer.garmin.com/connect-iq/sdk/)
