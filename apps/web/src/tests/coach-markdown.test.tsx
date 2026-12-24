import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { CoachMarkdown, stripLeakedToolMarkup } from "../components/CoachMarkdown";

it("strips leaked DSML tool-call markup from saved assistant messages", () => {
  const leaked =
    'Готово, посмотрите черновик.\n< | DSML | parameter name="summary" string="true">Неделя 1 базы</ | DSML | parameter> < | DSML | parameter name="operation" string="true">plan_week</ | DSML | parameter>';
  const { container } = render(<CoachMarkdown content={leaked} />);
  expect(screen.getByText(/Готово, посмотрите черновик/)).toBeTruthy();
  expect(container.textContent).not.toContain("DSML");
  expect(container.textContent).not.toContain("plan_week");
});

it("strips fullwidth DSML blocks and truncated tails", () => {
  const leaked =
    '<｜DSML｜invoke name="propose_plan_diff"><｜DSML｜parameter name="items" string="true">[{"name":"Swim"}]';
  const { container } = render(<CoachMarkdown content={leaked} />);
  expect(container.textContent).not.toContain("DSML");
  expect(container.textContent).not.toContain("propose_plan_diff");
  expect(stripLeakedToolMarkup(leaked)).toBe("");
});
