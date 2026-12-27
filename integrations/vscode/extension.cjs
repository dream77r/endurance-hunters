"use strict";

const { analyze, render, failure, maxLength } = require("./preview.cjs");

function activate(context, vscode = require("vscode")) {
  const lang = vscode.env.language.startsWith("ru") ? "ru" : "en";
  const ru = lang === "ru";
  let panel;
  function report(message) {
    if (panel) panel.webview.html = "";
    vscode.window.showErrorMessage(message);
  }
  function preview() {
    const document = vscode.window.activeTextEditor?.document;
    if (!document || !/\.zwo$/i.test(document.fileName)) {
      report(ru ? "Откройте файл .zwo." : "Open a .zwo file.");
      return;
    }
    if (document.offsetAt(document.lineAt(document.lineCount - 1).range.end) > maxLength) {
      report(ru ? "Лимит — 1 048 576 символов." : "Maximum length is 1,048,576 characters.");
      return;
    }
    try {
      const html = render(analyze(document.getText()), lang);
      if (!panel) {
        panel = vscode.window.createWebviewPanel(
          "enduranceHunters.zwo",
          ru ? "ZWO · Интервалы" : "ZWO · Intervals",
          { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
          { enableScripts: false, localResourceRoots: [], enableCommandUris: false },
        );
        panel.onDidDispose(() => { panel = undefined; });
      } else {
        panel.reveal(vscode.ViewColumn.Beside, true);
      }
      panel.webview.html = html;
    } catch (error) {
      report(failure(error, lang));
    }
  }
  context.subscriptions.push(vscode.commands.registerCommand("enduranceHunters.previewZwo", preview));
}

module.exports = { activate };
