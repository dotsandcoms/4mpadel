export const PLAYING_LEVELS = ['Beginner', 'Intermediate', 'Advanced', 'Open'];

// Gender and age divisions used to share this field. Only translate explicit skill levels.
export function playingLevel(value) {
  const label = String(value || '').trim().replace(/^(?:men['’]s|ladies)\s+/i, '').replace(/^open\s*\(pro\/elite\)$/i, 'Open');
  return PLAYING_LEVELS.find(level => level.toLowerCase() === label.toLowerCase()) || '';
}
