import { PublicPage } from "@/components/public/PublicPage";
import { CREDITS_PAGE_CONTENT } from "@/lib/public-pages/pages/credits";

export default function CreditsScreen() {
  return <PublicPage page="credits" pageContent={CREDITS_PAGE_CONTENT} />;
}
