## React Native-Specific Execution Rules

### Platform Handling
- Use `Platform.OS` or `Platform.select()` for platform-specific code
- Create `.ios.tsx` and `.android.tsx` files for complex platform differences
- Always test on both iOS and Android (or document platform limitations)

### Navigation
- Define navigation structure before building screens
- Use typed navigation with `RootStackParamList`
- Handle deep linking configuration early

### Performance
- Use `FlatList` with `keyExtractor` and `getItemLayout` for long lists
- Avoid inline functions in render — use `useCallback`
- Use `React.memo()` for pure components
- Move heavy computation off the JS thread with `InteractionManager`

### Styling
- Always use `StyleSheet.create()` — never inline style objects
- Use `Dimensions` or `useWindowDimensions` for responsive layouts
- Test on different screen sizes

### Testing
- Use `@testing-library/react-native` for component tests
- Mock native modules with `jest.mock()`
- Test user interactions with `fireEvent`
- Include platform-specific test cases
