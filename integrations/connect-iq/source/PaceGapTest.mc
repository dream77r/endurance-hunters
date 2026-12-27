// SPDX-License-Identifier: AGPL-3.0-only
import Toybox.Test;

(:test)
function testPaceGap(logger) {
    Test.assertEqual("0", paceGap(0, 0, 300));
    Test.assertEqual("0", paceGap(1000, 300000, 300));
    Test.assertEqual("+12", paceGap(1000, 312000, 300));
    Test.assertEqual("-10", paceGap(1000, 290000, 300));
    Test.assertEqual("0", paceGap(2500, 900000, 360));
    Test.assertEqual("-1", paceGap(500, 149500, 300));
    Test.assertEqual("+1", paceGap(500, 150500, 300));
    Test.assertEqual("0", paceGap(500, 150499, 300));
    Test.assertEqual("--", paceGap(null, 300000, 300));
    Test.assertEqual("--", paceGap(1000, null, 300));
    Test.assertEqual("--", paceGap(1000, 300000, null));
    Test.assertEqual("--", paceGap(1000, 300000, 59));
    Test.assertEqual("--", paceGap(1000, 300000, 3601));
    return true;
}
