/** How a citation resolves. Personas decide when to cite, so this holds under any of them. */
export const citationGuidance = `- **Citation numbers**: Cite a source as [number], using the \`sourceId\` given with it. Numbers in earlier answers belong to those answers; never reuse them.`;

/** For research prompts, where a persona may replace the default citation rules with none. */
export const researchCitationGuidance = `${citationGuidance}
- **When to cite**: Unless your formatting instructions say otherwise, cite figures, dates, quotes, and disputed claims, each right after the claim.`;
