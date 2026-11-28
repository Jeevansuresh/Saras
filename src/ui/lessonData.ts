export interface TutorStep {
  title: string;
  line: string;
  narration: string;
}

export interface TutorLesson {
  title: string;
  topic: string;
  language: string;
  steps: TutorStep[];
  checkQuestion: string;
}

export const sampleLesson: TutorLesson = {
  title: "Find the final velocity",
  topic: "PHYSICS · MOTION",
  language: "en-IN",
  steps: [
    { title: "Start with the equation", line: "v = u + at", narration: "Start with the equation for final velocity: v equals u plus a times t." },
    { title: "Substitute the known values", line: "v = 2 + (3 × 4)", narration: "Initial velocity is two metres per second. Acceleration is three metres per second squared, for four seconds. Substitute those values into the equation." },
    { title: "Calculate the result", line: "v = 14 m/s", narration: "Three times four is twelve. Add the initial two, so the final velocity is fourteen metres per second." },
  ],
  checkQuestion: "If the time doubled and acceleration stayed the same, what would happen to the final velocity?",
};

export const demoLesson: TutorLesson = {
  title: sampleLesson.title,
  topic: sampleLesson.topic,
  language: sampleLesson.language,
  steps: sampleLesson.steps,
  checkQuestion: sampleLesson.checkQuestion,
};
