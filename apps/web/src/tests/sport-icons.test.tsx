import { render } from "@testing-library/react";
import { expect, it } from "vitest";

import type { SportGroup } from "../analyticsCards";
import { iconPathsForSport, SportIcon, SPORT_CSS_VAR } from "../components/StatsIcons";

it("gives each sport a distinct icon shared by statistics and share cards", () => {
  const sports = Object.keys(SPORT_CSS_VAR) as SportGroup[];
  const paths = sports.map(iconPathsForSport);
  expect(new Set(paths).size).toBe(sports.length);

  const { container } = render(<>{sports.map(sport => <SportIcon key={sport} sport={sport} />)}</>);
  expect(Array.from(container.querySelectorAll("svg path"), path => path.getAttribute("d"))).toEqual(paths);
});

it("uses the selected plyo box for CrossFit", () => {
  expect(iconPathsForSport("crossfit")).toBe("M2 7l10-4 10 4v10l-10 4-10-4ZM2 7l10 4 10-4M12 11v10M5 12l3 1");
});
