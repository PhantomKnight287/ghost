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
