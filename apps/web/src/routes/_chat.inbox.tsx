import { createFileRoute } from "@tanstack/react-router";

import { NeedsYouPage } from "../components/inbox/NeedsYouPage";

export const Route = createFileRoute("/_chat/inbox")({
  component: NeedsYouPage,
});
