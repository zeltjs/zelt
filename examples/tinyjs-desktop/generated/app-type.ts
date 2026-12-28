// THIS FILE IS GENERATED. DO NOT EDIT.

export type AppType = import('hono').Hono<import('hono/types').BlankEnv, {
    "/api/status": {
        $get: ({
            input: Record<never, never>;
        } & {
            output: {
                code: "INTERNAL_ERROR";
                readonly message: string;
            };
            outputFormat: "json";
            status: 500;
        }) | ({
            input: Record<never, never>;
        } & {
            output: {
                runtime: string;
                desktop: string;
                transport: string;
                context: string;
            };
            outputFormat: "json";
            status: 200;
        });
    };
} & {
    "/api/tasks": {
        $get: ({
            input: Record<never, never>;
        } & {
            output: {
                code: "INTERNAL_ERROR";
                readonly message: string;
            };
            outputFormat: "json";
            status: 500;
        }) | ({
            input: Record<never, never>;
        } & {
            output: {
                tasks: readonly {
                    readonly id: number;
                    readonly title: string;
                    readonly done: boolean;
                }[];
            };
            outputFormat: "json";
            status: 200;
        });
    };
} & {
    "/api/tasks": {
        $post: ({
            input: Record<never, never> & {
                json: {
                    title: string;
                };
            };
        } & {
            output: {
                code: "INTERNAL_ERROR";
                readonly message: string;
            };
            outputFormat: "json";
            status: 500;
        }) | ({
            input: Record<never, never> & {
                json: {
                    title: string;
                };
            };
        } & {
            output: {
                readonly id: number;
                readonly title: string;
                readonly done: boolean;
            };
            outputFormat: "json";
            status: 201;
        }) | ({
            input: Record<never, never> & {
                json: {
                    title: string;
                };
            };
        } & {
            output: {
                code: "BAD_REQUEST";
                message: string;
            };
            outputFormat: "json";
            status: 400;
        }) | ({
            input: Record<never, never> & {
                json: {
                    title: string;
                };
            };
        } & {
            output: {
                code: "UNSUPPORTED_MEDIA_TYPE";
                message: string;
            };
            outputFormat: "json";
            status: 415;
        }) | ({
            input: Record<never, never> & {
                json: {
                    title: string;
                };
            };
        } & {
            output: {
                code: "VALIDATION_FAILED";
                readonly issues: readonly ({
                    readonly message: string;
                    readonly path: readonly (string | number)[];
                    kind: "schema";
                    type: "string";
                    expected: "string";
                } | {
                    readonly message: string;
                    readonly path: readonly (string | number)[];
                    kind: "validation";
                    type: "min_length";
                    expected: ">=1";
                    requirement: 1;
                } | {
                    readonly message: string;
                    readonly path: readonly (string | number)[];
                    kind: "validation";
                    type: "max_length";
                    expected: "<=200";
                    requirement: 200;
                } | {
                    readonly message: string;
                    readonly path: readonly (string | number)[];
                    kind: "schema";
                    type: "object";
                    readonly expected: "Object" | `"${string}"`;
                })[];
            };
            outputFormat: "json";
            status: 400;
        });
    };
} & {
    "/api/tasks/:id": {
        $patch: ({
            input: {
                param: {
                    id: string;
                };
            } & {
                json: {
                    done: boolean;
                };
            };
        } & {
            output: {
                code: "INTERNAL_ERROR";
                readonly message: string;
            };
            outputFormat: "json";
            status: 500;
        }) | ({
            input: {
                param: {
                    id: string;
                };
            } & {
                json: {
                    done: boolean;
                };
            };
        } & {
            output: {
                code: "BAD_REQUEST";
                message: string;
            };
            outputFormat: "json";
            status: 400;
        }) | ({
            input: {
                param: {
                    id: string;
                };
            } & {
                json: {
                    done: boolean;
                };
            };
        } & {
            output: {
                code: "UNSUPPORTED_MEDIA_TYPE";
                message: string;
            };
            outputFormat: "json";
            status: 415;
        }) | ({
            input: {
                param: {
                    id: string;
                };
            } & {
                json: {
                    done: boolean;
                };
            };
        } & {
            output: {
                readonly id: number;
                readonly title: string;
                readonly done: boolean;
            };
            outputFormat: "json";
            status: 200;
        }) | ({
            input: {
                param: {
                    id: string;
                };
            } & {
                json: {
                    done: boolean;
                };
            };
        } & {
            output: {
                message: string;
            };
            outputFormat: "json";
            status: 404;
        }) | ({
            input: {
                param: {
                    id: string;
                };
            } & {
                json: {
                    done: boolean;
                };
            };
        } & {
            output: {
                code: "VALIDATION_FAILED";
                readonly issues: readonly ({
                    readonly message: string;
                    readonly path: readonly (string | number)[];
                    kind: "schema";
                    type: "object";
                    readonly expected: "Object" | `"${string}"`;
                } | {
                    readonly message: string;
                    readonly path: readonly (string | number)[];
                    kind: "schema";
                    type: "boolean";
                    expected: "boolean";
                })[];
            };
            outputFormat: "json";
            status: 400;
        });
    };
} & {
    "/api/tasks/:id": {
        $delete: ({
            input: {
                param: {
                    id: string;
                };
            } & Record<never, never>;
        } & {
            output: {
                code: "INTERNAL_ERROR";
                readonly message: string;
            };
            outputFormat: "json";
            status: 500;
        }) | ({
            input: {
                param: {
                    id: string;
                };
            } & Record<never, never>;
        } & {
            output: undefined;
            outputFormat: "body";
            status: 204;
        }) | ({
            input: {
                param: {
                    id: string;
                };
            } & Record<never, never>;
        } & {
            output: {
                message: string;
            };
            outputFormat: "json";
            status: 404;
        });
    };
} & {
    "/api/window/title": {
        $post: ({
            input: Record<never, never> & {
                json: {
                    title: string;
                };
            };
        } & {
            output: {
                code: "INTERNAL_ERROR";
                readonly message: string;
            };
            outputFormat: "json";
            status: 500;
        }) | ({
            input: Record<never, never> & {
                json: {
                    title: string;
                };
            };
        } & {
            output: {
                code: "BAD_REQUEST";
                message: string;
            };
            outputFormat: "json";
            status: 400;
        }) | ({
            input: Record<never, never> & {
                json: {
                    title: string;
                };
            };
        } & {
            output: {
                code: "UNSUPPORTED_MEDIA_TYPE";
                message: string;
            };
            outputFormat: "json";
            status: 415;
        }) | ({
            input: Record<never, never> & {
                json: {
                    title: string;
                };
            };
        } & {
            output: {
                code: "VALIDATION_FAILED";
                readonly issues: readonly ({
                    readonly message: string;
                    readonly path: readonly (string | number)[];
                    kind: "schema";
                    type: "string";
                    expected: "string";
                } | {
                    readonly message: string;
                    readonly path: readonly (string | number)[];
                    kind: "validation";
                    type: "min_length";
                    expected: ">=1";
                    requirement: 1;
                } | {
                    readonly message: string;
                    readonly path: readonly (string | number)[];
                    kind: "validation";
                    type: "max_length";
                    expected: "<=200";
                    requirement: 200;
                } | {
                    readonly message: string;
                    readonly path: readonly (string | number)[];
                    kind: "schema";
                    type: "object";
                    readonly expected: "Object" | `"${string}"`;
                })[];
            };
            outputFormat: "json";
            status: 400;
        }) | ({
            input: Record<never, never> & {
                json: {
                    title: string;
                };
            };
        } & {
            output: {
                title: string;
            };
            outputFormat: "json";
            status: 200;
        });
    };
}, "/">;
