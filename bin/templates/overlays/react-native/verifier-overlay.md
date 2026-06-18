## React Native-Specific Verification

### Platform Checks
- [ ] Platform-specific code uses `Platform.OS` or `Platform.select()`
- [ ] No web-only APIs used (`document`, `window`, `localStorage`)
- [ ] Assets imported with `require()` for local files

### Component Checks
- [ ] `FlatList` has `keyExtractor` and optimized rendering
- [ ] `StyleSheet.create()` used (no inline style objects)
- [ ] Navigation screens registered in navigator configuration

### Performance Checks
- [ ] No inline arrow functions in JSX render (use `useCallback`)
- [ ] Heavy lists use `FlatList` not `ScrollView` with `.map()`
- [ ] Images have explicit dimensions

### Testing Checks
- [ ] Component tests use `@testing-library/react-native`
- [ ] Native modules properly mocked in jest setup
