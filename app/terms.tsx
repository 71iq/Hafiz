import { PublicPage } from "@/components/public/PublicPage";
import { TERMS_PAGE_CONTENT } from "@/lib/public-pages/pages/terms";

export default function TermsScreen() {
  return <PublicPage page="terms" pageContent={TERMS_PAGE_CONTENT} />;
}
