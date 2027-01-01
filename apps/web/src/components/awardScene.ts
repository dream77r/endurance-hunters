import type { AchievementCollectionItem } from "../achievements";
import type { Milestone } from "../year";
import type { Scene } from "./awardArt";

export function newSceneFor(item: AchievementCollectionItem): Scene {
  if (item.key === "challenge_finish" || item.key === "season_challenge_collection" ||
      item.key === "challenge_finisher") return "finish";
  if (item.group === "multisport") return "crew";
  if (item.group === "days" || item.group === "regular") return "week";
  return "finish";
}

export const scenes: Record<string, Scene> = {
  run: "run", bike: "ride", swim: "swim", weeks: "week", sessions: "finish",
  days: "week", special: "finish", totalRun: "run", totalBike: "ride", totalSwim: "swim",
};
export const sceneOf = (a: Milestone) => scenes[a.kind];
