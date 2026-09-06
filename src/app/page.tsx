import type { Metadata } from "next";
import { HallClient } from "@/components/HallClient";
import {
  HALL_PAGE_TITLE,
  SITE_NAME,
  TEACHER_ZONE_TAGLINE,
} from "@/lib/constants";

export const metadata: Metadata = {
  title: `${HALL_PAGE_TITLE}｜${SITE_NAME}`,
  description: TEACHER_ZONE_TAGLINE,
};

export default function HomePage() {
  return <HallClient />;
}
