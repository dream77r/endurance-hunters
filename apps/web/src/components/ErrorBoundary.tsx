import { Component, type ErrorInfo, type ReactNode } from "react";
import i18n from "../i18n";
import { CARD, MUTED, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";

interface Props {
  children: ReactNode;
  resetKey?: string;
}

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Keep header/navigation intact and show the fallback card.
  }

  componentDidUpdate(prevProps: Props) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <main className="journal-page max-w-2xl">
        <section role="alert" className={`${CARD} space-y-4 p-6`}>
          <h2>{i18n.t("errors.boundaryTitle")}</h2>
          <p className={MUTED}>{i18n.t("errors.boundaryBody")}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={PRIMARY_BUTTON}
              onClick={() => window.location.reload()}
            >
              {i18n.t("errors.boundaryReload")}
            </button>
            <a href="/" className={SECONDARY_BUTTON}>
              {i18n.t("errors.boundaryHome")}
            </a>
          </div>
        </section>
      </main>
    );
  }
}
