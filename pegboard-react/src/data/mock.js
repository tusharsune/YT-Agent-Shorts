import { EXT } from "../lib/constants.js";

// Mock data, ported unchanged from the static prototype. Lives in memory only.

const episodes = [
  { id: 1, title: "The cube that solves itself", stage: 4, date: null,
    hook: { score: 8.6, note: "Strong curiosity gap in the first line. The payoff lands at scene 4, which keeps people to the end." },
    script: [
      { line: "Nobody taught this cube how to solve itself.", visual: "Macro shot, scrambled cube on a worn desk.", voice: "Calm, close-mic, slightly amused." },
      { line: "Watch the top layer. It turns on its own.", visual: "Slow push-in, quarter turn with no hands.", voice: "Drop to a near whisper." },
      { line: "Then the sides begin to line up.", visual: "Cut to the faces settling into colour.", voice: "Let it breathe, no rush." },
      { line: "Some things only look like magic until you slow down.", visual: "Solved cube, light fades.", voice: "Warm, a half smile." } ] },
  { id: 2, title: "Grandpa's cube", stage: 4, date: null,
    hook: { score: 7.9, note: "Emotional opening, but the object is not named until scene 2. Consider moving it into the first line." },
    script: [
      { line: "He never finished it. Forty years on a shelf.", visual: "Dusty cube on a bookshelf, side light.", voice: "Soft, slow, a little low." },
      { line: "I finally turned the first side.", visual: "Hands, close up, a slight tremble.", voice: "Quiet, steady." },
      { line: "It still clicked.", visual: "Cube turns, tight click.", voice: "One beat of silence before this." } ] },
  { id: 3, title: "Why the last layer feels like magic", stage: 5, date: null,
    hook: { score: 8.2, note: "Clear promise in the title. The hook relies on a question; test a statement version." },
    script: [
      { line: "Four moves. That is all the last layer needs.", visual: "Top-down view, cube in two hands.", voice: "Confident, quick." },
      { line: "Your brain keeps expecting chaos.", visual: "Faces tumble, then snap into place.", voice: "Playful." },
      { line: "And then it just lands.", visual: "Solved, a single clean sweep of light.", voice: "Satisfied exhale." } ] },
  { id: 4, title: "Rain on the window at 3am", stage: 6, date: "2026-11-27",
    hook: { score: 7.4, note: "Mood-first. Hook is atmosphere, so rely on the first image and the opening sound." },
    script: [
      { line: "It is 3am and the rain has not stopped.", visual: "Window, blurred streetlight, rain.", voice: "Hushed, close." },
      { line: "Somewhere a kettle is clicking off.", visual: "Kitchen light, steam.", voice: "Slower." },
      { line: "You are not the only one awake.", visual: "Another lit window across the street.", voice: "Gentle, final." } ] },
  { id: 5, title: "The first sticker you peel", stage: 7, date: "2026-11-18",
    hook: { score: 9.1, note: "Tactile, instantly recognisable, and the payoff is in the first two seconds." },
    script: [
      { line: "You remember the first one you peeled.", visual: "Thumbnail lifts a corner sticker.", voice: "Warm, knowing." },
      { line: "Nobody admits they did it on purpose.", visual: "Quick cut, guilty smile.", voice: "Light humour." } ] },
  { id: 6, title: "Everyone has a drawer like this", stage: 1, date: null,
    hook: { score: 6.8, note: "Draft only. Relatable premise, but no concrete image in the opening line yet." },
    script: [
      { line: "Cables, batteries, one key nobody can place.", visual: "Open drawer, overhead.", voice: "Dry, observational." },
      { line: "(second scene still being written)", visual: "To be decided.", voice: "To be decided." } ] },
  { id: 7, title: "The click that never gets old", stage: 5, date: null,
    hook: { score: 8.0, note: "Sound-led. Works well with a loud first click, less well with captions on mute." },
    script: [
      { line: "Listen to this.", visual: "Tight crop on a cube turning.", voice: "Just the word, then silence." },
      { line: "Again.", visual: "Same move, new angle.", voice: "Barely audible." },
      { line: "Still satisfying.", visual: "Hold on the solved cube.", voice: "Warm." } ] }
];

// [episode, scene, type, status, date, prompt]
const promptRows = [
  [1, 1, "image", "pending", null, "Macro shot of a scrambled 3x3 cube resting on a worn wooden desk, warm window light from the left, shallow depth of field, one sticker slightly peeled at the corner, vertical 9:16."],
  [1, 1, "voice", "pending", null, "Calm, close-mic, slightly amused: \"Nobody taught this cube how to solve itself.\" Pause 0.4 seconds after \"itself\". Unhurried pace."],
  [1, 2, "image", "fulfilled", "2026-11-21", "Close crop of a cube's top face mid-turn, motion softly blurred, same warm window light, vertical 9:16."],
  [1, 2, "video", "pending", null, "Slow push-in on the cube as the top layer turns a quarter turn on its own, no hands in frame, soft dust drifting in the light, 4 seconds, vertical."],
  [1, 3, "image", "pending", null, "Three faces of the cube partly aligned, colours saturated but natural, desk surface in soft focus, vertical 9:16."],
  [1, 4, "voice", "pending", null, "Warm, with a half smile: \"Some things only look like magic until you slow down.\" Let the last four words fall slowly."],
  [1, 4, "video", "pending", null, "Solved cube centred on the desk, window light slowly fading to dusk over 3 seconds, locked off camera, vertical."],
  [2, 1, "image", "pending", null, "A dusty cube on a wooden bookshelf between paperbacks, side light from a window, muted colours, vertical 9:16."],
  [2, 1, "voice", "fulfilled", "2026-11-22", "Soft, slow, a little low: \"He never finished it. Forty years on a shelf.\""],
  [2, 2, "image", "pending", null, "Close-up of an older pair of hands holding the cube, first turn beginning, slight tremble, warm tungsten light, vertical 9:16."],
  [2, 2, "voice", "pending", null, "Quiet and steady: \"I finally turned the first side.\""],
  [2, 3, "video", "pending", null, "Cube turns one side with a tight, satisfying click, hands in frame, 3 seconds, shallow depth of field, vertical."],
  [3, 1, "image", "fulfilled", "2026-11-14", "Top-down view of a cube held in two hands, last layer unsolved, neutral grey background, vertical 9:16."],
  [3, 1, "voice", "fulfilled", "2026-11-14", "Confident, quick: \"Four moves. That is all the last layer needs.\""],
  [3, 2, "video", "fulfilled", "2026-11-15", "Faces tumble and snap into place in a single smooth motion, 4 seconds, vertical."],
  [3, 3, "image", "fulfilled", "2026-11-15", "Solved cube with a single clean sweep of light across the top, vertical 9:16."],
  [4, 1, "image", "fulfilled", "2026-11-09", "Rain-streaked window at night, blurred streetlight, cool blue tones, vertical 9:16."],
  [4, 1, "voice", "fulfilled", "2026-11-09", "Hushed, close: \"It is 3am and the rain has not stopped.\""],
  [4, 2, "video", "fulfilled", "2026-11-10", "A kitchen at night, kettle clicking off, a thin line of steam, 4 seconds, vertical."],
  [5, 1, "image", "fulfilled", "2026-11-03", "A thumbnail lifting the corner of a coloured cube sticker, macro, vertical 9:16."],
  [5, 1, "voice", "fulfilled", "2026-11-03", "Warm, knowing: \"You remember the first one you peeled.\""],
  [5, 2, "video", "fulfilled", "2026-11-04", "Quick cut to a guilty smile over a cube with a missing sticker, 2 seconds, vertical."],
  [7, 1, "image", "fulfilled", "2026-11-18", "Tight crop on a cube mid-turn, sharp edges, dark backdrop, vertical 9:16."],
  [7, 2, "voice", "fulfilled", "2026-11-18", "Just the word \"Again.\" barely above a whisper."],
  [7, 2, "video", "fulfilled", "2026-11-19", "The same turn from a new angle, 3 seconds, clean click, vertical."]
];

export const voiceProfile =
`Tone: warm, close, a little amused. Never announcer-loud.
Pace: unhurried. Leave a beat of silence before the payoff line.
Words: short and concrete. No filler openings like "so" or "okay".
Delivery: sounds like a friend leaning in to show you something.
Avoid: clickbait phrasing, shouting, stacked superlatives.`;

export function createInitialData() {
  const prompts = promptRows.map((r, i) => {
    const ep = String(r[0]).padStart(2, "0"), sc = String(r[1]).padStart(2, "0");
    return {
      id: i + 1, ep: r[0], scene: r[1], type: r[2], status: r[3], date: r[4], text: r[5],
      file: r[3] === "fulfilled" ? `ep${ep}_s${sc}_${r[2]}.${EXT[r[2]]}` : null
    };
  });
  return { episodes: episodes.map(e => ({ ...e })), prompts };
}
