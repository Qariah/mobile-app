// @ai-generated
// Qariah (#1997): when a scrolling Mushaf page reports its end.
import {act, renderHook} from '@testing-library/react-native';
import {
  useOffsetListPageEnd,
  useScrolledPageEnd,
  useVerticalPageEnd,
} from '../usePageEnd';

const mockEnd = jest.fn();
jest.mock('@/services/goals/trackers', () => ({
  goalsMushafPageEnd: (page: number) => mockEnd(page),
}));
let mockGoalsOn = true;
jest.mock('@/services/goals/goalsSwitch', () => ({
  isGoalsOn: () => mockGoalsOn,
}));

function layout(height: number): never {
  const event: unknown = {
    nativeEvent: {layout: {x: 0, y: 0, width: 400, height}},
  };
  return event as never;
}
function scroll(y: number): never {
  const event: unknown = {nativeEvent: {contentOffset: {x: 0, y}}};
  return event as never;
}
const settle = () => act(() => jest.advanceTimersByTime(1000));

beforeEach(() => {
  jest.useFakeTimers();
  mockEnd.mockClear();
  mockGoalsOn = true;
});
afterEach(() => jest.useRealTimers());

describe('useScrolledPageEnd', () => {
  const page = async () =>
    (await renderHook(() => useScrolledPageEnd(7, 50))).result.current;

  it('reports the end at the end of the scroll, not before', async () => {
    const h = await page();
    h.onLayout(layout(800));
    h.onContentSizeChange(400, 2000);
    settle();
    h.onScroll(scroll(1100));
    expect(mockEnd).not.toHaveBeenCalled();
    h.onScroll(scroll(1150)); // 50 of empty space is left
    expect(mockEnd).toHaveBeenCalledWith(7);
  });

  it('a page that fits reports with no scroll', async () => {
    const h = await page();
    h.onLayout(layout(800));
    h.onContentSizeChange(400, 700);
    settle();
    expect(mockEnd).toHaveBeenCalledWith(7);
  });

  it('a page that is short only while its rows load does not report', async () => {
    const h = await page();
    h.onLayout(layout(800));
    h.onContentSizeChange(400, 100);
    act(() => jest.advanceTimersByTime(600));
    h.onContentSizeChange(400, 3000);
    settle();
    settle();
    expect(mockEnd).not.toHaveBeenCalled();
  });

  it('does nothing while the goals flag is off', async () => {
    mockGoalsOn = false;
    const h = await page();
    h.onLayout(layout(800));
    h.onContentSizeChange(400, 700);
    settle();
    h.onScroll(scroll(0));
    expect(mockEnd).not.toHaveBeenCalled();
  });
});

describe('useVerticalPageEnd', () => {
  it('reports the current page while its end is on the screen', async () => {
    let top = 0;
    const {result} = await renderHook(() =>
      useVerticalPageEnd(3, page => ({end: page * 1000, top, height: 800})),
    );
    result.current.onPage(3);
    settle();
    expect(mockEnd).not.toHaveBeenCalled();
    top = 2300; // 2300–3100: the end of page 3 (3000) shows
    result.current.onScroll();
    expect(mockEnd).toHaveBeenCalledWith(3);
  });

  it('a jump over the end does not report', async () => {
    let top = 2000;
    const {result} = await renderHook(() =>
      useVerticalPageEnd(3, page => ({end: page * 1000, top, height: 800})),
    );
    settle();
    act(() => jest.advanceTimersByTime(1000));
    top = 90_000;
    result.current.onScroll();
    expect(mockEnd).not.toHaveBeenCalled();
  });

  it('waits when the place is not known', async () => {
    const {result} = await renderHook(() => useVerticalPageEnd(3, () => null));
    result.current.onPage(3);
    settle();
    expect(mockEnd).not.toHaveBeenCalled();
  });
});

describe('useOffsetListPageEnd', () => {
  const offsets = [100, 700, 2700, 4700];

  it('starts at the page that the reader opened, with no scroll event', async () => {
    const {result} = await renderHook(() => useOffsetListPageEnd(1, offsets));
    result.current.onLayout(layout(800));
    result.current.onPage(1); // page 1 is 100–700: it fits
    settle();
    expect(mockEnd).toHaveBeenCalledWith(1);
  });

  it('a page taller than the screen reports after the scroll', async () => {
    const {result} = await renderHook(() => useOffsetListPageEnd(2, offsets));
    result.current.onLayout(layout(800));
    result.current.onPage(2);
    settle();
    expect(mockEnd).not.toHaveBeenCalled();
    result.current.onScroll(scroll(1900));
    expect(mockEnd).toHaveBeenCalledWith(2);
  });
});
