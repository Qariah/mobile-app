// @ai-generated
// The amount control of the goal sheet (#2076): the typed text and the buttons.
import React, {useState} from 'react';
import {Pressable, Text} from 'react-native';
import {act, fireEvent, render, screen} from '@testing-library/react-native';
import '@/i18n';
import {GoalStepper} from '../GoalStepper';
import {StepButton} from '../StepButton';

jest.mock('@expo/vector-icons', () => ({Feather: () => null}));

const saved = jest.fn();

function Host({start = 20}: {start?: number}) {
  const [value, setValue] = useState(start);
  return (
    <>
      <GoalStepper unit="minutes" value={value} days={1} onChange={setValue} />
      <Pressable testID="preset" onPress={() => setValue(60)} />
      <Pressable testID="save" onPress={() => saved(value)} />
      <Text>{`value ${value}`}</Text>
    </>
  );
}

const field = () => screen.getByTestId('goal-stepper-input');

describe('GoalStepper', () => {
  beforeEach(() => saved.mockClear());

  it('a typed amount counts before the field loses the focus', () => {
    render(<Host />);
    fireEvent(field(), 'focus');
    fireEvent.changeText(field(), '45');
    fireEvent.press(screen.getByTestId('save'));
    expect(saved).toHaveBeenCalledWith(45);
    expect(field().props.value).toBe('45');
  });

  it('keeps the last amount for an empty field, and writes it on blur', () => {
    render(<Host />);
    fireEvent(field(), 'focus');
    fireEvent.changeText(field(), '');
    fireEvent.press(screen.getByTestId('save'));
    expect(saved).toHaveBeenCalledWith(20);
    fireEvent(field(), 'blur');
    expect(field().props.value).toBe('20');
  });

  it('limits a typed amount, and shows the limit on blur', () => {
    render(<Host />);
    fireEvent(field(), 'focus');
    fireEvent.changeText(field(), '99999');
    expect(field().props.value).toBe('99999');
    fireEvent(field(), 'blur');
    expect(field().props.value).toBe('600');
    expect(screen.getByText('value 600')).toBeTruthy();
  });

  it('a preset changes the text of a field with the focus, and stays', () => {
    render(<Host />);
    fireEvent(field(), 'focus');
    fireEvent.press(screen.getByTestId('preset'));
    expect(field().props.value).toBe('60');
    fireEvent(field(), 'blur');
    expect(screen.getByText('value 60')).toBeTruthy();
  });
});

describe('StepButton', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('a long press stops when the button is disabled', () => {
    const onStep = jest.fn();
    const button = (disabled: boolean) => (
      <StepButton
        direction={-1}
        onStep={onStep}
        disabled={disabled}
        label="less"
        style={null}
        testID="less"
      />
    );
    const {rerender} = render(button(false));
    fireEvent(screen.getByTestId('less'), 'longPress');
    act(() => jest.advanceTimersByTime(1000));
    const steps = onStep.mock.calls.length;
    expect(steps).toBeGreaterThan(2);
    rerender(button(true));
    act(() => jest.advanceTimersByTime(1000));
    expect(onStep).toHaveBeenCalledTimes(steps);
  });
});
