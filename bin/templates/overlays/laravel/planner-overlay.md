## Laravel-Specific Planning

### Task Ordering
1. **Database first**: Migrations and models before controllers
2. **Validation second**: Form Requests before controller logic
3. **API last**: Resources and routes after business logic
4. **Tests throughout**: Each task should include its test

### Standard Feature Pattern
For each new feature, plan these tasks in order:
1. Migration + Model + Factory
2. Form Request (validation rules)
3. Service/Action class (business logic)
4. Controller (thin, delegates to service)
5. API Resource (JSON serialization)
6. Route registration + middleware
7. Feature test

### must_haves Template for Laravel
```yaml
truths:
  - "Migration creates {table} with all required columns"
  - "Model has $fillable for mass-assignable fields"
  - "Form Request validates all user input with correct rules"
  - "Controller delegates to Service, returns API Resource"
  - "Routes registered in routes/api.php or routes/web.php with correct middleware"
  - "Feature test covers happy path and validation errors"
artifacts:
  - path: "database/migrations/xxxx_create_{table}_table.php"
  - path: "app/Models/{Model}.php"
  - path: "app/Http/Requests/{StoreModel}Request.php"
  - path: "app/Http/Controllers/{Model}Controller.php"
  - path: "app/Http/Resources/{Model}Resource.php"
  - path: "routes/api.php"
    contains: "Route::apiResource|Route::prefix"
  - path: "tests/Feature/{Model}Test.php"
```
