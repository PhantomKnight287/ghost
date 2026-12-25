import { onlyTogglesTasks } from './task-toggles.js';

describe('onlyTogglesTasks', () => {
  const body =
    '<!-- marker -->\n- [ ] review\n  1. [x] nested\n> * [X] quoted\n\nsee [ ] here';

  it('allows ticking and unticking any task, whatever its marker', () => {
    expect(onlyTogglesTasks(body, body.replace('- [ ]', '- [x]'))).toBe(true);
    expect(onlyTogglesTasks(body, body.replace('1. [x]', '1. [ ]'))).toBe(true);
    expect(onlyTogglesTasks(body, body.replace('* [X]', '* [ ]'))).toBe(true);
    expect(onlyTogglesTasks(body, body)).toBe(true);
  });

  it('reads list numbers of several digits, which must stay as they were', () => {
    expect(onlyTogglesTasks('120. [ ] a', '120. [x] a')).toBe(true);
    expect(onlyTogglesTasks('120. [ ] a', '130. [x] a')).toBe(false);
  });

  it('takes a long run of digits in its stride', () => {
    const digits = '0'.repeat(500_000);
    const started = performance.now();
    expect(onlyTogglesTasks(digits, digits)).toBe(true);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it.each([
    ['a word', body.replace('review', 'approve')],
    ['a hidden marker', body.replace('marker', 'other')],
    ['a box that is no task', body.replace('see [ ]', 'see [x]')],
    ['a removed task', body.replace('- [ ] review\n', '')],
    ['a box filled with something else', body.replace('- [ ]', '- [y]')],
    ['a word beside a tick', body.replace('- [ ] review', '- [x] approve')],
    ['nothing left', null],
  ])('refuses %s', (_, after) => {
    expect(onlyTogglesTasks(body, after)).toBe(false);
  });
});
