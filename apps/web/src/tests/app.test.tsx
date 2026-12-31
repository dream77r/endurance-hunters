import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import App from "../App";
import { saveSessionToken } from "../authSession";
import { AuthPanel } from "../components/AuthPanel";
import i18n from "../i18n";

const RUSSIAN_NAV = [
  "Сегодня",
  "Календарь",
  "Библиотека и Наука",
];

describe("App", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
  });

  it("keeps all journal sections behind one disclosure on the morning screen", () => {
    render(<App />);

    expect(screen.getByRole("heading", { name: "Endurance Hunters" })).toBeInTheDocument();
    expect(screen.getByText("Календарь")).not.toBeVisible();
    fireEvent.click(screen.getByText("Основные разделы"));
    expect(screen.getByRole("link", { name: "Настройки" })).toBeVisible();
    for (const label of RUSSIAN_NAV) {
      expect(screen.getByRole("link", { name: label })).toBeVisible();
    }
    expect(screen.queryByRole("link", { name: "Клубы и Челленджи" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Тренды Pro" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Открыть мой дневник" })).toBeInTheDocument();
  });

  it("switches the whole interface to English", async () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "EN" }));

    fireEvent.click(screen.getByText(i18n.t("nav.label")));
    expect(await screen.findByRole("link", { name: "Calendar" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Library & Science" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Clubs & Challenges" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Pro Trends" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open my journal" })).toBeInTheDocument();
  });

  it("keeps Statistics in daily nav without duplicating Trends Pro in More", async () => {
    saveSessionToken("test-token", "athlete-1");
    history.replaceState(null, "", "/");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({})));
    try {
      render(<App />);
      expect(screen.getByRole("link", { name: "Статистика" })).toHaveAttribute("href", "/stats");
      expect(document.querySelector(".header-theme")).toBeNull();
      fireEvent.click(screen.getByText(i18n.t("nav.more")));
      expect(screen.queryByRole("link", { name: "Тренды Pro" })).not.toBeInTheDocument();
      expect(await screen.findByRole("alert")).toHaveTextContent(i18n.t("common.error"));
      expect(screen.getByRole("button", { name: i18n.t("morning.refresh") })).toBeVisible();
    } finally {
      window.localStorage.clear();
      window.sessionStorage.clear();
      vi.unstubAllGlobals();
    }
  });

  it("explains when Telegram registration is disabled on this server", async () => {
    const fetch = vi.spyOn(window, "fetch").mockResolvedValue(
      Response.json({ detail: "Telegram Login is disabled" }, { status: 503 }),
    );
    try {
      render(<AuthPanel
        open
        setOpen={vi.fn()}
        onChange={vi.fn()}
        serverStatus={{
          demo_enabled: false,
          email_registration_enabled: true,
          telegram_enabled: true,
          passkey_enabled: true,
        }}
      />);
      fireEvent.click(screen.getByRole("button", { name: /через Telegram/ }));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "На этом сервере вход через Telegram пока не настроен. Воспользуйтесь электронной почтой.",
      );
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      fetch.mockRestore();
    }
  });
});
