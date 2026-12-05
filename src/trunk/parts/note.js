// dsh-dot/trunk/parts/note: how this works, the first thing in her system prompt (dot.trunk.behavior).
import { prompt } from '../../prompts.js';

/** `vars()`: the behaviour note's placeholders. */
export const notePart = ({ vars = () => ({}) } = {}) => ({ name: 'note', blocks: (who = 'her') => (who === 'her' ? [{ name: 'note', owner: 'us', limit: 800, text: prompt('dot.trunk.behavior', vars()).trim() }] : []) });
