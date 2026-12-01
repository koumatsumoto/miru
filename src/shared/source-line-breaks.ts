// Each scan owns its cursor; a CRLF pair is one break in the original source.
export const sourceLineBreaks = () => /\r\n?|\n/gu;
