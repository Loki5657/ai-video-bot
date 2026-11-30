// Every kids video gets its own look. The styles rotate day by day, and the day's song, rhyme and story never share
// one. All are bright, friendly styles that picture AIs draw well.
export const ART_STYLES = [
  "bright 3D animated cartoon still, Pixar-like, soft rounded shapes, big shiny eyes, vivid colours, soft sunny light",
  "soft watercolor children's picture-book illustration, gentle pastel colours, white paper texture, delicate outlines",
  "colourful paper cut-out craft collage, layered coloured paper with soft drop shadows, handmade look",
  "claymation style, cute plasticine figures with fingerprint texture, handmade clay sets, warm studio lighting",
  "flat vector cartoon, bold clean outlines, bright flat colours, simple geometric shapes, modern kids app look",
  "crayon and coloured-pencil drawing on paper, like a happy child's artwork, warm and playful scribbly texture",
  "felt and fabric craft style, stitched plush characters, wool and felt textures, cosy handmade feel",
  "2D hand-drawn kids TV cartoon, thick outlines, cheerful saturated colours, expressive faces",
  "glossy 3D toy render, characters like smooth vinyl toys, candy colours, soft reflections, playroom feel",
  "storybook gouache painting, rich warm colours, visible gentle brush strokes, cosy fairy-tale feel",
];

/** The art style for today's song (0), rhyme (1) or story (2). */
export function styleFor(format: "song" | "rhyme" | "story", day = Math.floor(Date.now() / 86_400_000)): string {
  const offset = { song: 0, rhyme: 1, story: 2 }[format];
  return ART_STYLES[(day * 3 + offset) % ART_STYLES.length];
}

/** Rules that keep every video visually different and interesting to a small child. */
export const VARIETY_RULES = `VISUAL VARIETY (very important):
- Show a DIFFERENT kind of thing in almost every line or scene, from many worlds: animals, birds, bugs, vehicles, toys, clothes,
  nature, sky and weather, sea, home, playground, school, music instruments, sports, space, kitchen, garden, festivals.
- Do NOT default to fruit or food: at most 1-2 food items in the whole video unless the topic itself is food.
- For a learning topic, use several different examples (e.g. colours: a red fire truck, a blue whale, a yellow sun, a green frog,
  an orange tiger, a purple balloon), each one big, clear and easy to recognise.
- Big, clear, friendly faces looking at the viewer in most pictures; one main action per picture; never more than 2-3 characters.
- Settings change through the video (park, beach, bedroom, farm, space, rainy street...), never the same backdrop twice in a row.`;
