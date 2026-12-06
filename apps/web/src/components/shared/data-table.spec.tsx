import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DataTable, type Column } from './data-table';

interface Row {
  id: string;
  title: string;
}

const columns: Column<Row>[] = [{ key: 'title', header: '资源名称', render: (row) => row.title }];

const rows: Row[] = [
  { id: 'a', title: '海报' },
  { id: 'b', title: '封面' },
];

function selectionLabel(row: Row) {
  return `选择资源 ${row.title}`;
}

describe('DataTable 选择复选框', () => {
  it('表头全选和每一行都有可访问名称', () => {
    render(
      <DataTable
        columns={columns}
        data={rows}
        keyExtractor={(row) => row.id}
        onSelectionChange={() => {}}
        getSelectionLabel={selectionLabel}
      />,
    );

    expect(screen.getByRole('checkbox', { name: '全选当前页' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '选择资源 海报' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '选择资源 封面' })).toBeInTheDocument();
  });

  it('未提供行名称时回退为「选择此项」', () => {
    render(
      <DataTable
        columns={columns}
        data={rows}
        keyExtractor={(row) => row.id}
        onSelectionChange={() => {}}
      />,
    );

    expect(screen.getAllByRole('checkbox', { name: '选择此项' })).toHaveLength(2);
  });

  it('勾选行与全选当前页的选中行为保持不变', () => {
    const onSelectionChange = vi.fn();
    const onRowClick = vi.fn();
    const { rerender } = render(
      <DataTable
        columns={columns}
        data={rows}
        keyExtractor={(row) => row.id}
        selectedIds={new Set(['keep'])}
        onSelectionChange={onSelectionChange}
        getSelectionLabel={selectionLabel}
        onRowClick={onRowClick}
      />,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: '选择资源 海报' }));
    expect(onRowClick).not.toHaveBeenCalled();
    expect([...(onSelectionChange.mock.calls[0][0] as Set<string>)]).toEqual(['keep', 'a']);

    fireEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }));
    expect([...(onSelectionChange.mock.calls[1][0] as Set<string>)].sort()).toEqual([
      'a',
      'b',
      'keep',
    ]);

    rerender(
      <DataTable
        columns={columns}
        data={rows}
        keyExtractor={(row) => row.id}
        selectedIds={new Set(['a', 'b', 'keep'])}
        onSelectionChange={onSelectionChange}
        getSelectionLabel={selectionLabel}
        onRowClick={onRowClick}
      />,
    );

    expect(screen.getByRole('checkbox', { name: '全选当前页' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '选择资源 海报' })).toBeChecked();

    fireEvent.click(screen.getByRole('checkbox', { name: '全选当前页' }));
    expect([...(onSelectionChange.mock.calls[2][0] as Set<string>)]).toEqual(['keep']);
  });

  it('未开启选择时不渲染复选框', () => {
    render(<DataTable columns={columns} data={rows} keyExtractor={(row) => row.id} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});
