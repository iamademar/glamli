/** Short HH:MM timestamp for chat messages (matches the prototype's nowTime). */
export function nowTime(): string {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
