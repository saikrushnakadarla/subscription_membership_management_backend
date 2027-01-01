class AppError extends Error {
  /**
   * @param {number} statusCode HTTP status code
   * @param {string} message user-facing message
   * @param {object} [options] { code, errors }
   */
  constructor(statusCode, message, options = {}) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = options.code || null;
    this.errors = options.errors || null;
    this.isOperational = true;
  }
}

module.exports = AppError;
