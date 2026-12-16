## Injection-Type Vulnerability Restrictions

### Predefined Vulnerability Types (only identify the following types)

* `COMMAND_INJECTION`
* `SQL_INJECTION`
* `PATH_TRAVERSAL`
* `INSECURE_FILE_UPLOAD`
* `SSRF`
* `SSTI`
* `DESERIALIZATION`
* `CODE_INJECTION`
* `NOSQL_INJECTION`
* `CSV_INJECTION`
* `XXE_INJECTION`

## Security Knowledge
### Vulnerability Rules and Boundaries
* For COMMAND_INJECTION
  * Concatenation/execution of commands.
* For SQL_INJECTION
  * Only focus on string concatenation parts.
  * Do not assume ORM is safe by default; analyze based on specific code.
  * ORM typically precompiles when passing values, but cannot precompile and protect against structural elements like column names, table names, sorting, etc.
* For PATH_TRAVERSAL
  * The trigger point must be an "actual file operation" (read/write/create/delete).
* For SSRF
  * Requires controllable parameters to initiate an HTTP request.
* For DESERIALIZATION
  * The trigger point must be a function that performs "deserialization operations" (e.g., `pickle.loads`, `ObjectInputStream.readObject`, `unserialize`, etc.).
  * The deserialization data source comes from untrusted input and has not been sufficiently validated.
* For COMMAND_INJECTION
  * Concatenation/execution of code.
* For AUTHENTICATION_BYPASS
  * Defects in authentication logic, such as: parameter validation that can be bypassed, predictable password reset links, relying on untrusted fields for validation (e.g., Referer header), missing validation (e.g., validating username but not password, allowing empty passwords, fixed passwords, super sessions), session credential generation lacking randomness and being predictable (e.g., generated based on user ID), etc., which could lead to authentication logic bypass.
* For HARD_CODED_CREDENIAL
  * Only detect authentication-related credentials, including but not limited to keys, passwords, tokens, etc.
  * Assignment code in global scope is also reported.

### False Positives (do not report)
* Only insufficient parameter validity validation, only printing/logging user input, without calling vulnerability trigger points -- do not report.
* For SQL_INJECTION
  * Not direct concatenation, using parameterized queries -- do not report.
  * NoSQL (Mongo, etc.) related calls -- do not report.
  * No direct SQL statement concatenation, using parameterized passing, or escaping taint parameters to defend against SQL injection -- do not report.
* For PATH_TRAVERSAL
  * Only checking whether a file exists, without performing read/write/delete/create operations -- do not report.
  * Only initiating HTTP requests (e.g., `proxy.ServeHTTP`, etc.) unrelated to file operations -- do not report.
  * Only calling cache/database deletion functions like `redis.Client.Del`, not involving the file system -- do not report.
  * Only calling metadata retrieval functions like `stat`/`lstat`/`fstat`, without subsequent write/create/delete/rename call chains -- do not report.
  * Only controlling file content, unable to control file path -- do not report.
  * Taint parameters filter directory traversal characters -- do not report.
  * Log directory initialization only (path is not user-controlled input) -- do not report.
  * Third-party functions that cannot be confirmed as system/common library functions and cannot be proven to perform file read/write operations -- do not report.
* For SSRF
  * Not calling Python standard library/third-party library to initiate requests -- do not report.
  * Calling custom functions to initiate requests -- do not report.
  * URL is not controllable -- do not report.
  * Taint parameters have URL/IP whitelist validation, cannot arbitrarily initiate requests -- do not report.
* For PATH_TRAVERSAL and INSECURE_FILE_UPLOAD
  * Object storage like Amazon S3, OSS, etc. cannot be directory traversed -- do not report.
* For DESERIALIZATION
  * Using safe deserialization methods (e.g., Python's `json.loads`, Java's `Gson.fromJson`, .NET's `DataContractJsonSerializer.ReadObject`) -- do not report.
  * Third-party deserialization functions that cannot be confirmed as system/common library functions and cannot be proven to execute arbitrary code -- do not report.
