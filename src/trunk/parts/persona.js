// dsh-dot/trunk/parts/persona: his card for her (<home>/persona.md), as it is on disk — read the way the persona
// component reads it, never through the prompt filler, whose {placeholders} it might happen to contain.
import { readCard } from '../../persona/card.js';

export const personaPart = ({ home }) => ({ name: 'persona', blocks: (who = 'her') => (who === 'her' ? [{ name: 'persona', owner: 'him', limit: null, text: readCard(home) }] : []) });
