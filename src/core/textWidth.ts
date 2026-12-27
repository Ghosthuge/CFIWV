// src/core/textWidth.ts
// Shared display-width model. The checker and the canvas must agree, or a label
// the renderer shows fine gets flagged by the gate (or worse, the reverse).

/** Wide (full-width) characters: CJK ideographs, kana, hangul, CJK punctuation, fullwidth forms, emoji. */
export const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/u;

/** Width of one narrow character in em. Measured against the canvas card font. */
export const ASCII_EM = 0.55;

/** Width of one wide character in em. */
export const WIDE_EM = 1;

/** Display width of `text` in em. */
export function displayWidthEm(text: string): number {
    let width = 0;
    for (const char of text) {
        width += WIDE.test(char) ? WIDE_EM : ASCII_EM;
    }
    return width;
}

/**
 * Label budget in em. Card is 228px wide with 14/12px side padding, a 4px left
 * border and a 1px border; at 13px that leaves ~197px ≈ 15.1em. 14em keeps a
 * margin for the ellipsis.
 */
export const LABEL_MAX_EM = 14;
