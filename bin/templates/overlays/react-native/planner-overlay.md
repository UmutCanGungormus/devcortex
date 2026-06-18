## React Native-Specific Planning

### Task Ordering
1. **Navigation first**: Define navigation structure before screens
2. **Shared components**: Plan reusable components before screen-specific ones
3. **Platform handling**: Consider both iOS and Android in each task
4. **Performance**: Plan FlatList optimization tasks alongside data display tasks

### Standard Feature Pattern
For each new screen/feature, plan these tasks:
1. Navigation registration (add to navigator)
2. Screen component with StyleSheet
3. Shared sub-components (if needed)
4. Platform-specific adjustments (Platform.OS checks)
5. Tests (component + interaction)

### must_haves Template for React Native
```yaml
truths:
  - "Screen renders correctly on both iOS and Android"
  - "Navigation to/from screen works with correct params"
  - "StyleSheet.create used (no inline styles)"
  - "FlatList has keyExtractor for list screens"
artifacts:
  - path: "app/{screen}.tsx or src/screens/{Screen}.tsx"
  - path: "components/{Component}.tsx"
```
