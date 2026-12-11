import { fsrs, createEmptyCard, Rating, State, type Card, type ReviewLog, type Grade, type FSRS } from "ts-fsrs";
import {
  DEFAULT_DECK_ENABLE_FUZZ,
  DEFAULT_DECK_ENABLE_SHORT_TERM,
  DEFAULT_DECK_LEARNING_STEPS,
  DEFAULT_DECK_MAXIMUM_INTERVAL,
  DEFAULT_DECK_RELEARNING_STEPS,
  DEFAULT_DECK_REQUEST_RETENTION,
  type DeckReviewSettings,
} from "./types";

type SchedulerSettings = Pick<
  DeckReviewSettings,
  "requestRetention" | "maximumInterval" | "enableFuzz" | "enableShortTerm" | "learningSteps" | "relearningSteps"
>;

const DEFAULT_SCHEDULER: FSRS = fsrs({
  request_retention: DEFAULT_DECK_REQUEST_RETENTION,
  maximum_interval: DEFAULT_DECK_MAXIMUM_INTERVAL,
  enable_fuzz: DEFAULT_DECK_ENABLE_FUZZ,
  enable_short_term: DEFAULT_DECK_ENABLE_SHORT_TERM,
  learning_steps: DEFAULT_DECK_LEARNING_STEPS,
  relearning_steps: DEFAULT_DECK_RELEARNING_STEPS,
});

const MAX_SCHEDULER_CACHE = 16;
const schedulerCache = new Map<string, FSRS>();

function getScheduler(settings?: SchedulerSettings): FSRS {
  if (!settings) return DEFAULT_SCHEDULER;
  const requestRetention = settings.requestRetention ?? DEFAULT_DECK_REQUEST_RETENTION;
  const maximumInterval = settings.maximumInterval ?? DEFAULT_DECK_MAXIMUM_INTERVAL;
  const enableFuzz = settings.enableFuzz ?? DEFAULT_DECK_ENABLE_FUZZ;
  const enableShortTerm = settings.enableShortTerm ?? DEFAULT_DECK_ENABLE_SHORT_TERM;
  const learningSteps = settings.learningSteps ?? DEFAULT_DECK_LEARNING_STEPS;
  const relearningSteps = settings.relearningSteps ?? DEFAULT_DECK_RELEARNING_STEPS;
  const key = `${requestRetention}|${maximumInterval}|${enableFuzz ? 1 : 0}|${enableShortTerm ? 1 : 0}|${learningSteps.join(",")}|${relearningSteps.join(",")}`;
  const cached = schedulerCache.get(key);
  if (cached) {
    schedulerCache.delete(key);
    schedulerCache.set(key, cached);
    return cached;
  }
  const instance = fsrs({
    request_retention: requestRetention,
    maximum_interval: maximumInterval,
    enable_fuzz: enableFuzz,
    enable_short_term: enableShortTerm,
    learning_steps: learningSteps,
    relearning_steps: relearningSteps,
  });
  if (schedulerCache.size >= MAX_SCHEDULER_CACHE) {
    const oldest = schedulerCache.keys().next().value;
    if (oldest !== undefined) schedulerCache.delete(oldest);
  }
  schedulerCache.set(key, instance);
  return instance;
}

/** Grade a card and return { card, log } for the given rating */
export function gradeCard(card: Card, now: Date, rating: Grade, settings?: DeckReviewSettings): { card: Card; log: ReviewLog } {
  return getScheduler(settings).next(card, now, rating);
}

export { createEmptyCard, Rating, State };
export type { Card, ReviewLog, Grade };
