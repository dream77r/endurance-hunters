import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it } from "vitest";

import i18n from "../i18n";
import { BuilderPage } from "../pages/BuilderPage";
import { WorkoutsPage } from "../pages/WorkoutsPage";
import { rides } from "../workouts/rides";

beforeEach(async () => { await i18n.changeLanguage("en"); });
afterEach(() => {
  cleanup();
  history.replaceState(null, "", "/");
});

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function file(ext: string) {
  const link = document.querySelector<HTMLAnchorElement>(`[download$=".${ext}"]`)!;
  expect(link.href).toMatch(/^data:/);
  return decodeURIComponent(link.href.slice(link.href.indexOf(",") + 1));
}

it("combines filters, announces empty results and resets the library", () => {
  render(<WorkoutsPage />);
  change("Duration", "short");
  change("Level", "easy");
  expect(document.querySelector("#canal")).toBeTruthy();
  expect(document.querySelector("#coast")).toBeNull();
  change("Level", "hard");
  expect(screen.queryAllByRole("article")).toHaveLength(0);
  expect(screen.getByRole("status").textContent).toMatch(/No rides/);
  fireEvent.click(screen.getByText("Clear filters"));
  expect(screen.getAllByRole("article")).toHaveLength(rides.length);
});

it.each(["ru", "en"])("prerenders %s with relative exports only", async lang => {
  await i18n.changeLanguage(lang);
  const html = renderToStaticMarkup(<BuilderPage />);
  expect(html).not.toMatch(/builder\.|workouts\./);
  expect(html.match(/download=/g)).toHaveLength(2);
});

it("opens a template, edits, repeats, reorders and deletes without mutating the source", () => {
  history.replaceState(null, "", "/workouts/builder#hills");
  render(<BuilderPage />);
  expect(file("zwo").match(/<SteadyState/g)).toHaveLength(8);
  change("Minutes 1", "0");
  expect(screen.queryAllByRole("link").filter(link => link.hasAttribute("download"))).toHaveLength(0);
  change("Seconds 1", "30");
  change("% FTP 1", "115");
  fireEvent.click(screen.getByRole("button", { name: "Repeat 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Move down 2" }));
  expect(file("mrc")).toContain("0\t115\r\n0.5\t115\r\n0.5\t65\r\n4.5\t65\r\n4.5\t115");
  fireEvent.click(screen.getByRole("button", { name: "Move up 3" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete 1" }));
  expect(file("zwo")).toContain('Duration="30" Power="1.15"');
  expect(screen.getByText("30:30")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add interval" }));
  expect(file("zwo").match(/<SteadyState/g)).toHaveLength(9);
  expect(rides[1].steps[0]).toEqual([5, 50]);
  change("% FTP 1", "0");
  expect(document.querySelector("[download]")).toBeNull();
});

it("exports rounded watts only with FTP and calendar only with a local start", () => {
  history.replaceState(null, "", "/workouts/builder#canal");
  render(<BuilderPage />);
  change("FTP (W)", "-1");
  expect(document.querySelector('[download$=".erg"]')).toBeNull();
  change("FTP (W)", "210");
  expect(file("erg")).toContain("MINUTES WATTS\r\n[END COURSE HEADER]\r\n[COURSE DATA]\r\n0\t95\r\n4\t95\r\n4\t116");
  change("Start (local time)", "2027-04-15T09:30");
  const event = file("ics");
  expect(event).toContain("DTSTART:" + new Date("2027-04-15T09:30").toISOString().replace(/[-:]/g, "").replace(".000", ""));
  expect(event).toContain("DURATION:PT1500S\r\n");
  expect(event).toMatch(/UID:.+\r\nDTSTAMP:\d{8}T\d{6}Z/);
  expect(event.endsWith("END:VEVENT\r\nEND:VCALENDAR\r\n")).toBe(true);
});

it.each(["en", "ru"])("imports a local chat plan for ZWO export (%s)", async lang => {
  await i18n.changeLanguage(lang);
  render(<BuilderPage />);
  fireEvent.click(screen.getByText(i18n.t("builder.fromChat")));
  const input = screen.getByRole("textbox", {name: i18n.t("builder.paste")});
  fireEvent.change(input, { target: { value: "600@50,2400@80,600@50" } });
  fireEvent.click(screen.getByText(i18n.t("builder.apply")));
  expect(file("zwo")).toContain('Duration="2400" Power="0.8');
  expect(screen.getByRole("status")).toHaveTextContent("60:00");
  for (const value of ["0@50", "12@301", "30@x", "1@80,https://example.com", "1@80,".repeat(101) + "1@80"]) {
    fireEvent.change(input, { target: { value } });
    expect(screen.getByText(i18n.t("builder.apply"))).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("60:00");
  }
});
