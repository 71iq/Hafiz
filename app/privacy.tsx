import { PublicPage } from "@/components/public/PublicPage";
import { PRIVACY_PAGE_CONTENT } from "@/lib/public-pages/pages/privacy";

export default function PrivacyScreen() {
  return <PublicPage page="privacy" pageContent={PRIVACY_PAGE_CONTENT} />;
}
