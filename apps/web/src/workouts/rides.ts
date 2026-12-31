export type Step = [minutes: number, percent: number];
type Ride = { id: string; steps: Step[] };
export const levels = ["easy", "steady", "hard"] as const;

export const rides: (Ride & { level: typeof levels[number] })[] = [
  { id: "canal", level: "easy", steps: [[4, 45], [4, 55], [12, 62], [5, 45]] },
  { id: "hills", level: "steady", steps: [[5, 50], [4, 65], [5, 82], [3, 55], [5, 82], [3, 55], [5, 82], [5, 45]] },
  { id: "ridge", level: "hard", steps: [[6, 50], [5, 70], [3, 90], [4, 55], [5, 90], [4, 55], [7, 90], [6, 65], [5, 45]] },
  { id: "coast", level: "steady", steps: [[6, 50], [6, 60], [18, 68], [4, 50], [18, 73], [4, 60], [4, 45]] },
  { id: "park", level: "easy", steps: [[5, 45], [5, 55], [5, 45]] },
  { id: "harbor", level: "steady", steps: [[4, 45], [4, 75], [2, 55], [4, 75], [2, 55], [4, 75], [2, 55], [3, 45]] },
  { id: "switchbacks", level: "hard", steps: [
    [5, 50], [4, 70], [1, 110], [2, 50], [1, 110], [2, 50], [1, 110], [2, 50],
    [1, 110], [2, 50], [1, 110], [2, 50], [1, 110], [2, 50], [5, 45],
  ] },
  { id: "bridge", level: "steady", steps: [[5, 45], [6, 60], [6, 70], [6, 80], [6, 70], [6, 60], [5, 45]] },
  { id: "passes", level: "hard", steps: [
    [6, 50], [6, 75], [3, 95], [3, 105], [3, 95], [3, 105], [6, 55],
    [3, 95], [3, 105], [3, 95], [3, 105], [6, 65], [4, 45],
  ] },
  { id: "forest", level: "steady", steps: [[5, 50], [15, 70], [5, 50], [15, 70], [5, 50], [15, 70], [5, 50]] },
  { id: "plateau", level: "hard", steps: [[5, 50], [5, 65], [20, 85], [10, 55], [20, 85], [5, 65], [5, 45]] },
  { id: "lake", level: "easy", steps: [[15, 50], [60, 65], [15, 50]] },
];

export function duration(steps: Step[]) {
  return steps.reduce((total, [minutes]) => total + Math.round(minutes * 60), 0);
}

function file(filename: string, content: string, mime = "application/octet-stream") {
  const format = filename.split(".").at(-1)!.toUpperCase();
  return { format, filename, href: "data:" + mime + "," + encodeURIComponent(content) };
}

// Only trusted library IDs and the fixed editor ID are used for filenames and XML.
export function rideFiles({ id, steps }: Ride, ftp?: number) {
  const name = "Endurance Hunters " + id;
  const zwo = [
    "<workout_file>",
    "<author>Endurance Hunters</author>",
    `<name>${name}</name>`,
    "<sportType>bike</sportType>",
    "<workout>",
    ...steps.map(([minutes, percent]) =>
      `<SteadyState Duration="${Math.round(minutes * 60)}" Power="${percent / 100}"/>`),
    "</workout>",
    "</workout_file>",
  ];
  function course(watts?: number) {
    const filename = id + (watts ? ".erg" : ".mrc");
    const rows = [
      "[COURSE HEADER]", "VERSION = 2", "UNITS = METRIC",
      "DESCRIPTION = " + name, "FILE NAME = " + filename,
      watts ? "MINUTES WATTS" : "MINUTES PERCENT", "[END COURSE HEADER]", "[COURSE DATA]",
    ];
    let seconds = 0;
    for (const [minutes, percent] of steps) {
      const target = watts ? Math.round(percent * watts / 100) : percent;
      // Duplicate transition times for vertical steps, keeping cumulative time exact.
      rows.push(Number((seconds / 60).toFixed(6)) + "\t" + target);
      seconds += Math.round(minutes * 60);
      rows.push(Number((seconds / 60).toFixed(6)) + "\t" + target);
    }
    rows.push("[END COURSE DATA]");
    return file(filename, rows.join("\r\n") + "\r\n");
  }
  return [
    file(id + ".zwo", zwo.join("\n") + "\n"),
    course(),
    ...(ftp ? [course(ftp)] : []),
  ];
}

export function calendarFile(steps: Step[], start: Date, uid: string) {
  const stamp = (date: Date) => date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  // All content lines are ASCII. Fold the interval list at 75 octets (RFC 5545).
  const description = "DESCRIPTION:" + steps.map(([minutes, percent]) =>
    Math.round(minutes * 60) + "s @ " + percent + "% FTP").join(" / ");
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Endurance Hunters//Training//EN",
    "BEGIN:VEVENT", "UID:" + uid, "DTSTAMP:" + stamp(new Date()), "DTSTART:" + stamp(start),
    "DURATION:PT" + duration(steps) + "S", "SUMMARY:Endurance Hunters Cycling",
    description.match(/.{1,74}/g)!.join("\r\n "),
    "END:VEVENT", "END:VCALENDAR", "",
  ];
  return file("cycling.ics", lines.join("\r\n"), "text/calendar;charset=utf-8");
}
