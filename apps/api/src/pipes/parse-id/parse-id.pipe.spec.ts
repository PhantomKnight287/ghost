import { GithubNotFoundError } from '../../lib/github/github.errors.js';
import { NUMBER, NUMERIC_ID } from './parse-id.pipe.js';

describe('ParseIdPipe', () => {
  it('reads an id up to the largest its column holds', () => {
    expect(NUMBER.transform('12')).toBe(12);
    expect(NUMBER.transform('2147483647')).toBe(2147483647);
    expect(NUMERIC_ID.transform('9007199254740991')).toBe(9007199254740991);
  });

  it.each(['2147483648', '-1', '1.5', '1e3', '0x10', '', 'latest'])(
    'answers a number of %j as not found',
    (value) => {
      expect(() => NUMBER.transform(value)).toThrow(GithubNotFoundError);
    },
  );

  it.each(['9007199254740992', '9223372036854775807', '99999999999999999999'])(
    'answers a numeric id of %s as not found',
    (value) => {
      expect(() => NUMERIC_ID.transform(value)).toThrow(GithubNotFoundError);
    },
  );
});
