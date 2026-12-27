const assert = require("node:assert/strict");
const { test } = require("node:test");
const { analyze, render, failure } = require("./preview.cjs");

const xml = body => `<workout_file>
  <sportType>bike</sportType>
  <workout>
    ${body}
  </workout>
</workout_file>`;

test("expands repeats, includes free rides and draws a descending cooldown", () => {
  const result = analyze(xml(`
    <Warmup Duration="60" PowerLow="0.4" PowerHigh="0.6"/>
    <Ramp Duration="20" PowerLow="0.6" PowerHigh="1.1"/>
    <IntervalsT Repeat="3" OnDuration="30" OffDuration="15" OnPower="1.2" OffPower=".5"/>
    <SteadyState Duration="90" Power="0.80"><textevent message="hello"/></SteadyState>
    <FreeRide Duration="15"/>
    <Cooldown Duration="60" PowerLow="0.4" PowerHigh="0.8"/>`));
  assert.equal(result.total, 380);
  assert.equal(result.steps.length, 11);
  assert.deepEqual(result.steps[2], { seconds: 30, from: 1.2, to: 1.2 });
  assert.equal(result.steps[9].from, null);
  assert.equal(result.steps[10].from, 0.8);
  assert.equal(result.steps[10].to, 0.4);
  for (const lang of ["en", "ru"]) {
    const html = render(result, lang);
    assert.match(html, /6:20/);
    assert.match(html, /120%/);
    assert.match(html, lang === "ru" ? /Свободно/ : /Free ride/);
    assert.equal(html.match(/<polygon /g).length, 10);
    assert.match(html, /default-src 'none'/);
    assert.doesNotMatch(html, /<script|hello|https?:/);
  }
});

test("reports bad structure and fields without rendering source data", () => {
  for (const body of [
    "", "text", "<Bogus/>", "<FreeRide Duration='0'/>", "<FreeRide Duration='1.5'/>",
    "<SteadyState Duration='1' Power='NaN'/>", "<SteadyState Duration='1' Power='-1'/>",
    "<Warmup Duration='60' PowerLow='0.2'/>", "<FreeRide Duration='10'><Ramp/></FreeRide>",
    "<IntervalsT Repeat='1000000000' OnDuration='1' OffDuration='1' OnPower='1' OffPower='0'/>",
  ]) assert.throws(() => analyze(xml(body)), { name: "WorkoutError" });
  const bad = xml("<FreeRide Duration='bad'/>");
  assert.throws(() => analyze(bad), error => {
    assert.match(failure(error, "ru"), /Строка 4.*Duration/);
    assert.match(failure(error, "en"), /Line 4.*Duration/);
    assert.doesNotMatch(failure(error, "en"), /bad/);
    return true;
  });
});

test("rejects malformed XML, DTDs, oversized inputs and non-bike sports", () => {
  const ride = xml("<FreeRide Duration='9'/>");
  for (const data of [
    ride + ride, ride.replace("bike", "run"), "<workout/>", "<workout_file/>",
    "<!DOCTYPE workout_file>" + ride, ride.slice(0, -1), " ".repeat(1100000),
    ride.replace("</workout_file>", "<workout/></workout_file>"),
  ]) assert.throws(() => analyze(data), { name: "WorkoutError" });
});

test("command reads only the active ZWO and disables scripts and local resources", () => {
  const { activate } = require("./extension.cjs");
  let run;
  const errors = [];
  const panel = { webview: {}, reveal() {}, onDidDispose() {} };
  const document = { fileName: "sample.txt", lineCount: 1, lineAt: () => ({ range: { end: 100 } }), offsetAt: end => end, getText() { throw new Error("unexpected read"); } };
  const api = {
    env: { language: "ru" },
    commands: { registerCommand(id, handler) { run = handler; } },
    ViewColumn: { Beside: 2 },
    window: {
      activeTextEditor: { document },
      showErrorMessage(message) { errors.push(message); },
      createWebviewPanel(id, title, position, options) {
        assert.equal(options.enableScripts, false);
        assert.deepEqual(options.localResourceRoots, []);
        return panel;
      },
    },
  };
  activate({ subscriptions: [] }, api);
  run();
  assert.match(errors[0], /\.zwo/);
  document.fileName = "sample.ZWO";
  document.getText = () => xml("<SteadyState Duration='90' Power='0.70'/>");
  run();
  assert.match(panel.webview.html, /1:30/);
  document.getText = () => xml("<SteadyState Duration='90'/>");
  run();
  assert.match(errors[1], /Power/);
  assert.doesNotMatch(panel.webview.html, /1:30/);
});

test("parses the documented example and rejects large expanded workouts", () => {
  const readme = require("node:fs").readFileSync(__dirname + "/README.md", "utf8");
  const example = readme.match(/<workout_file>[\s\S]*?<\/workout_file>/)[0];
  assert.equal(analyze(example).total, 360);
  assert.throws(() => analyze(xml("<FreeRide Duration='1'/>".repeat(1001))), /1000/);
});
