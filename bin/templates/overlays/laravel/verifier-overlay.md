## Laravel-Specific Verification

### Migration Checks
- [ ] Migration file exists for every new model
- [ ] Migration has both `up()` and `down()` methods
- [ ] Foreign key constraints defined with `->constrained()`
- [ ] Indexes added for frequently queried columns

### Model Checks
- [ ] `$fillable` or `$guarded` property set
- [ ] Relationships defined (hasMany, belongsTo, etc.)
- [ ] Factory exists in `database/factories/`

### Controller Checks
- [ ] Form Request used for validation (not inline `$request->validate()`)
- [ ] API Resource used for JSON responses
- [ ] No business logic in controller (delegated to Service/Action)

### Route Checks
- [ ] Route registered in `routes/api.php` or `routes/web.php`
- [ ] Route uses middleware for authentication/authorization
- [ ] RESTful naming convention followed

### Test Checks
- [ ] Feature test exists in `tests/Feature/`
- [ ] Uses `RefreshDatabase` trait
- [ ] Factory used for test data
- [ ] HTTP assertions used (`assertStatus`, `assertJson`, etc.)
