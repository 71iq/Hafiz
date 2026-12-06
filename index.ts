// The app's entry. The periodic engagement work (lib/engagement/background-task) must be defined at
// the entry module's top level, before Expo Router starts, so a headless start by Android's
// WorkManager finds it (engagement 3.13). Web loads an empty module in its place.
import "./lib/engagement/background-task";
import "expo-router/entry";
