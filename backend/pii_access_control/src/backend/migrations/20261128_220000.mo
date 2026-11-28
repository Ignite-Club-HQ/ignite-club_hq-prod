module {
  // Start at generation one. Existing personal and club ciphertext is untouched.
  public func migration(_ : {}) : { var app_admin_name_generation : Nat } {
    { var app_admin_name_generation = 1 }
  };
};
