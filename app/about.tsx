import { PublicPage } from "@/components/public/PublicPage";
import { ABOUT_PAGE_CONTENT } from "@/lib/public-pages/pages/about";

export default function AboutScreen() {
  return <PublicPage page="about" pageContent={ABOUT_PAGE_CONTENT} />;
}
