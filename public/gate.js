// Answers can arrive late. When what may be shown has changed, an older answer must not bring back what was just hidden.
// Every answer carries a number that goes up with each change of the settings.
export const LATE = new Error('This answer is from before the last change.');

export class Gate {
  version = 0;

  // `forget` empties the page. It runs before an answer from after a change is used.
  constructor(forget) { this.forget = forget; }

  async ask(send) {
    const before = this.version;
    const res = await send();
    const version = Number(res.headers.get('x-llm-meter-view'));
    // Lower than what was known when asking: the server started again after the clock was set back. That is a change, too.
    if (version > this.version || (version < this.version && before === this.version)) {
      const first = !this.version;
      this.version = version;
      if (!first) this.forget();
    }
    if (version !== this.version) throw LATE;
    const data = await res.json();
    if (version !== this.version) throw LATE; // something changed while this was still coming in
    return data;
  }
}
