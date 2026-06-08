import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ModalStackProvider, useModalStack } from './modal-stack';

function wrapper({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <ModalStackProvider>{children}</ModalStackProvider>;
}

describe('modal stack (one-level guard)', () => {
  it('starts empty and openable', () => {
    const { result } = renderHook(() => useModalStack(), { wrapper });
    expect(result.current.depth).toBe(0);
    expect(result.current.canOpen).toBe(true);
  });

  it('after one layer opens, a second cannot (depth never exceeds one)', () => {
    const { result } = renderHook(() => useModalStack(), { wrapper });
    act(() => result.current.push());
    expect(result.current.depth).toBe(1);
    expect(result.current.canOpen).toBe(false);
  });

  it('closing the layer makes it openable again', () => {
    const { result } = renderHook(() => useModalStack(), { wrapper });
    act(() => result.current.push());
    act(() => result.current.pop());
    expect(result.current.depth).toBe(0);
    expect(result.current.canOpen).toBe(true);
  });

  it('throws if used outside the provider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useModalStack())).toThrow(/ModalStackProvider/);
    spy.mockRestore();
  });
});
