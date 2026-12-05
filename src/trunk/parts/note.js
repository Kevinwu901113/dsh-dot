// dsh-dot/trunk/parts/note: how this works, the first thing in her system prompt (dot.trunk.behavior).
import { prompt } from '../../prompts.js';

// How to read what comes in, how to speak, that not every word needs an answer; each part says how its own tools are used.
export const notePart = () => ({ name: 'note', blocks: (who = 'her') => (who === 'her' ? [{ name: 'note', owner: 'us', limit: 800, text: prompt('dot.trunk.behavior').trim() }] : []) });
