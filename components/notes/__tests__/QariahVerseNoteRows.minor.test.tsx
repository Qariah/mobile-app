// @ai-generated RFC-027 (#1068, owner answer 2a): a minor sees no "Publish
// Reflection" row, but can still edit or remove a Reflection that exists.
import React from 'react';
import {render} from '@testing-library/react-native';

let mockMinor = false;
jest.mock('@/services/ageSignals/minor', () => ({useIsMinor: () => mockMinor}));
jest.mock('@expo/vector-icons', () => ({Feather: () => null}));

import {QariahVerseNoteRows} from '../QariahVerseNoteRows';

function notes(hasReflection: boolean) {
  return {
    isRange: false,
    hasPersonalNote: false,
    hasReflection,
    onRemovePersonalNote: jest.fn(),
    onReflection: jest.fn(),
    onRemoveReflection: jest.fn(),
  } as unknown as React.ComponentProps<typeof QariahVerseNoteRows>['notes'];
}

const styles = {divider: {}, option: {}, optionPressed: {}, optionText: {}};

function labels(hasReflection: boolean): string[] {
  const {toJSON} = render(
    <QariahVerseNoteRows
      notes={notes(hasReflection)}
      styles={styles as never}
      iconColor="#000"
    />,
  );
  return JSON.stringify(toJSON()).match(/"(Publish|Edit|Remove)[^"]*"/g) ?? [];
}

describe('QariahVerseNoteRows for a minor', () => {
  it('shows "Publish Reflection" for an adult or an unknown age', () => {
    mockMinor = false;
    expect(labels(false).join()).toMatch(/Publish/);
  });

  it('hides "Publish Reflection" for a minor', () => {
    mockMinor = true;
    expect(labels(false).join()).not.toMatch(/Publish/);
  });

  it('keeps "Edit" and "Remove" of an existing Reflection for a minor', () => {
    mockMinor = true;
    const shown = labels(true).join();
    expect(shown).toMatch(/Edit/);
    expect(shown).toMatch(/Remove/);
  });
});
