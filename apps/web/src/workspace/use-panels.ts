import { computed, onMounted, onBeforeUnmount, shallowRef } from 'vue';
export type Drawer = 'journal' | 'nodes' | 'chronology' | 'scenarios';
export type Panel = 'left' | 'right' | 'bottom';
export type WorkspacePanel = Panel | 'arrangement';
export type MapTool = 'flow' | 'arrangement';
export function usePanels() {
  const media = matchMedia('(max-width: 880px)');
  const sideways = matchMedia('(min-width: 520px) and (max-width: 880px) and (max-height: 520px) and (orientation: landscape)');
  const horizontal = shallowRef(sideways.matches);
  const compact = shallowRef(media.matches),
    order = shallowRef<WorkspacePanel[]>([]),
    drawer = shallowRef<Drawer | null>(null),
    foreground = shallowRef<MapTool>();
  const sizes = shallowRef({
    left: 270,
    right: 394,
    bottom: 292,
    sheet: 315,
    scenarios: 455,
    scenarioSheet: 415,
  });
  const update = () => {
    compact.value = media.matches;
    horizontal.value = sideways.matches;
    foreground.value = undefined;
  };
  for (const query of [media, sideways]) {
    onMounted(() => query.addEventListener('change', update));
    onBeforeUnmount(() => query.removeEventListener('change', update));
  }
  const top = computed(() => order.value.at(-1));
  function requested(side: WorkspacePanel) {
    return order.value.includes(side) && (!compact.value || top.value === side);
  }
  function prioritize(tool?: MapTool) {
    foreground.value = tool;
  }
  function close(side: WorkspacePanel) {
    if (side === 'arrangement') prioritize();
    order.value = order.value.filter((p) => p !== side);
    if (side === 'bottom') drawer.value = null;
  }
  function show(side: WorkspacePanel, tab?: Drawer) {
    prioritize();
    const remaining = order.value.filter(p => p !== side && !(compact.value && p === 'arrangement'));
    order.value = [...remaining, side];
    if (side === 'bottom') drawer.value = tab ?? 'journal';
  }
  const variables = {
    left: '--nav-size',
    right: '--inspection-size',
    bottom: '--drawer-size',
    sheet: '--sheet-size',
  };
  function sizeKey(key: keyof typeof variables) {
    if (drawer.value === 'scenarios') {
      if (key === 'bottom') return 'scenarios';
      if (key === 'sheet' && top.value === 'bottom') return 'scenarioSheet';
    }
    return key;
  }
  const style = computed(() =>
    Object.fromEntries(
      Object.entries(variables).map(([k, variable]) => [
        variable,
        sizes.value[sizeKey(k as keyof typeof variables)] + 'px',
      ]),
    ),
  );
  function sizeProps(side: Panel) {
    const key = compact.value ? 'sheet' : side;
    return {
      side: horizontal.value ? ('right' as const) : compact.value ? ('bottom' as const) : side,
      variable: variables[key],
      size: sizes.value[sizeKey(key)],
      set: (value: number) => {
        sizes.value = { ...sizes.value, [sizeKey(key)]: value };
      },
    };
  }
  return {
    show,
    close,
    prioritize,
    requested,
    get foreground() { return foreground.value; },
    sizeProps,
    get style() {
      return style.value;
    },
    get compact() {
      return compact.value;
    },
    get top() {
      return top.value;
    },
    get drawer() {
      return drawer.value;
    },
    shown: (side: WorkspacePanel) => requested(side) && (!foreground.value || side === 'arrangement'),
  };
}
