export const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
export const indent = (text) => text.replace(/^/gm, "  ");
export const tail = (text, lines) => text.trim().split("\n").slice(-lines).join("\n");
