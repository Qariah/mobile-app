// @ai-generated
import {readerMoment, type SeenProgress} from '../readerMoment';

const at = (value: number, over: Partial<SeenProgress> = {}): SeenProgress => ({
  goalId: 'r',
  target: 2,
  value,
  met: value >= 2,
  daily: true,
  ...over,
});

describe('readerMoment (#1997)', () => {
  it('no haptic when the reader opens, and none for a page before the goal', () => {
    expect(readerMoment(null, at(5))).toBeNull();
    expect(readerMoment(at(0), at(1))).toBeNull();
  });
  it('met: the page that reaches the goal, also when it goes past it', () => {
    expect(readerMoment(at(1), at(2))).toBe('met');
    expect(readerMoment(at(1), at(3))).toBe('met');
  });
  it('past: each new page after that; the same count gives none', () => {
    expect(readerMoment(at(2), at(3))).toBe('past');
    expect(readerMoment(at(3), at(4))).toBe('past');
    expect(readerMoment(at(3), at(3))).toBeNull();
  });
  it('a longer goal gives the haptic of the goal, and none for a page past it', () => {
    const week = {daily: false};
    expect(readerMoment(at(1, week), at(2, week))).toBe('met');
    expect(readerMoment(at(2, week), at(3, week))).toBeNull();
  });
  it('none for a new day or for a goal that the person changed', () => {
    expect(readerMoment(at(4), at(0))).toBeNull();
    expect(
      readerMoment(at(3, {target: 5, met: false}), at(4, {target: 3})),
    ).toBeNull();
    expect(readerMoment(at(3), at(4, {goalId: 'other'}))).toBeNull();
  });
});
