import { lazy, Suspense, type ComponentProps } from "react";
import type { MemorizeHeroZayt, SessionHabitCards } from "./SessionHabitCards";

const Cards = lazy(() => import("./SessionHabitCards").then((m) => ({ default: m.SessionHabitCards })));
const HeroZayt = lazy(() => import("./SessionHabitCards").then((m) => ({ default: m.MemorizeHeroZayt })));

export function LazySessionHabitCards(props: ComponentProps<typeof SessionHabitCards>) {
  return (
    <Suspense fallback={null}>
      <Cards {...props} />
    </Suspense>
  );
}

export function LazyMemorizeHeroZayt(props: ComponentProps<typeof MemorizeHeroZayt>) {
  return (
    <Suspense fallback={null}>
      <HeroZayt {...props} />
    </Suspense>
  );
}
