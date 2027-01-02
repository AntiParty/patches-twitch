/**
 * CSRF Protection Middleware
 * Provides CSRF token generation and validation for admin routes
 */
import csrf from 'csurf';
import express from 'express';

// CSRF protection middleware
export const csrfProtection = csrf({ cookie: false });

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * csurf stores a secret in the session of every visitor, which saves a session row for
 * each cookieless API call. It never verifies safe methods, so for those only create
 * the secret when a handler asks for a token. Other methods are verified as usual.
 */
export const lazyCsrfProtection: express.RequestHandler = (req, res, next) => {
    if (!SAFE_METHODS.has(req.method)) {
        csrfProtection(req, res, next);
        return;
    }
    req.csrfToken = () => {
        // Runs synchronously with session storage and replaces req.csrfToken.
        csrfProtection(req, res, (error?: unknown) => { if (error) throw error; });
        return req.csrfToken();
    };
    next();
};

// Middleware for admin login routes: parse urlencoded
export const adminLoginMiddleware = [
    express.urlencoded({ extended: false })
];

/**
 * CSRF error handler for admin routes
 * Must be used after routes that use CSRF protection
 */
export function csrfErrorHandler(err: any, req: any, res: any, next: any) {
    if (err.code !== 'EBADCSRFTOKEN') {
        return next(err);
    }
    res.status(403).send('Forbidden: invalid CSRF token');
}