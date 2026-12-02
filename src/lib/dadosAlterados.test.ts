// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { avisarDadosAlterados, useAoAlterarDados } from './dadosAlterados';

describe('aviso de dados alterados', () => {
  it('só relê a área avisada, e para de ouvir ao desmontar', () => {
    const painel = vi.fn();
    const financeiro = vi.fn();
    const a = renderHook(() => useAoAlterarDados('painel', painel));
    renderHook(() => useAoAlterarDados('financeiro', financeiro));
    avisarDadosAlterados(['painel']);
    expect(painel).toHaveBeenCalledTimes(1);
    expect(financeiro).not.toHaveBeenCalled();
    a.unmount();
    avisarDadosAlterados(['painel', 'financeiro']);
    expect(painel).toHaveBeenCalledTimes(1);
    expect(financeiro).toHaveBeenCalledTimes(1);
  });
});
