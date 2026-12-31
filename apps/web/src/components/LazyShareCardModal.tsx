import { lazy, Suspense, type ComponentProps } from "react";

import { RouteFallback } from "./RouteFallback";

export type { ShareModalMode } from "./ShareCardModal";

const Editor = lazy(() =>
  import("./ShareCardModal").then(module => ({ default: module.ShareCardModal })),
);

export function ShareCardModal(props: ComponentProps<typeof Editor>) {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Editor {...props} />
    </Suspense>
  );
}
