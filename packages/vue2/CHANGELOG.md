# @filumo/vue2

## 0.1.2

### Patch Changes

- 隔离 Vue 2 查看器旧实例迟到的状态、能力、错误和就绪回调，保持配置重建期间的实例归属正确。
- Updated dependencies
- Updated dependencies
  - @filumo/core@0.1.2
  - @filumo/dom@0.1.2

## 0.1.1

### Minor Changes

- f77cd60: 宿主工具栏操作支持自定义图标，DOM 图标采用挂载、更新和释放协议。React 接收 ReactNode 并使用 Portal，Vue 3 接收渲染函数并使用 Teleport，Vue 2 使用关联父实例的子组件。主栏和更多菜单共用图标定义，分别管理实例与尺寸观察，保留原有语义图标及显式隐藏能力。React Portal 通过 peerDependencies 使用宿主 react-dom。

### Patch Changes

- Updated dependencies [cf2cd37]
- Updated dependencies [f77cd60]
- Updated dependencies [f77cd60]
- Updated dependencies [f77cd60]
  - @filumo/core@0.1.1
  - @filumo/dom@0.1.1
