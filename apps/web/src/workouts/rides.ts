type Ride = {
  id: string;
  steps: [minutes: number, percent: number][];
};

export const rides: Ride[] = [
  { id: "canal", steps: [[4, 45], [4, 55], [12, 62], [5, 45]] },
  { id: "hills", steps: [[5, 50], [4, 65], [5, 82], [3, 55], [5, 82], [3, 55], [5, 82], [5, 45]] },
  { id: "ridge", steps: [[6, 50], [5, 70], [3, 90], [4, 55], [5, 90], [4, 55], [7, 90], [6, 65], [5, 45]] },
  { id: "coast", steps: [[6, 50], [6, 60], [18, 68], [4, 50], [18, 73], [4, 60], [4, 45]] },
];

// Keep the small static downloads in the prerendered page. As in endurance-core,
// ZWO uses seconds and FTP fractions, MRC uses minutes and FTP percentages.
export function rideFiles({ id, steps }: Ride) {
  const name = "Endurance Hunters " + id;
  const zwo = [
    "<workout_file>",
    "<author>Endurance Hunters</author>",
    `<name>${name}</name>`,
    "<sportType>bike</sportType>",
    "<workout>",
    ...steps.map(([minutes, percent]) =>
      `<SteadyState Duration="${minutes * 60}" Power="${percent / 100}"/>`),
    "</workout>",
    "</workout_file>",
  ];
  const mrc = [
    "[COURSE HEADER]", "VERSION = 2", "UNITS = METRIC",
    "DESCRIPTION = " + name, "FILE NAME = " + id + ".mrc",
    "MINUTES PERCENT", "[END COURSE HEADER]", "[COURSE DATA]",
  ];
  let elapsed = 0;
  for (const [minutes, percent] of steps) {
    // Write both ends so a change of effort is a step, not a ramp.
    mrc.push(`${elapsed}\t${percent}`);
    elapsed += minutes;
    mrc.push(`${elapsed}\t${percent}`);
  }
  mrc.push("[END COURSE DATA]");
  return [
    { format: "ZWO", filename: id + ".zwo", href: "data:application/octet-stream," + encodeURIComponent(zwo.join("\n") + "\n") },
    { format: "MRC", filename: id + ".mrc", href: "data:application/octet-stream," + encodeURIComponent(mrc.join("\r\n") + "\r\n") },
  ];
}
