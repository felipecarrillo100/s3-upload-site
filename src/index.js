#!/usr/bin/env node

const { S3Client, PutBucketWebsiteCommand, HeadBucketCommand, CreateBucketCommand } = require("@aws-sdk/client-s3");
const { Upload } = require("@aws-sdk/lib-storage");
const { program } = require("commander");
const fs = require("fs");
const path = require("path");
const mime = require("mime-types");
const { minimatch } = require("minimatch");
require("dotenv").config();

/**
 * s3-up: Enterprise-Grade S3 Deployment Utility
 */

// 1. Setup CLI Options
program
    .version("1.0.0")
    .name("s3-upload-site")
    .description("High-performance S3 Site Deployment with Glob Exclusions")
    .option("-s, --source <path>", "Source folder path")
    .option("-b, --bucket <name>", "Target S3 bucket name")
    .option("-m, --mode <type>", "Mode: 'website' or 'standard'")
    .option("-e, --endpoint <url>", "S3 endpoint URL (Default: LocalStack)")
    .option("-a, --aws", "Target real AWS S3 (Production Switch)")
    .option("-r, --region <name>", "AWS region")
    .option("-k, --key <value>", "S3 Access Key")
    .option("-S, --secret <value>", "S3 Secret Key")
    .option("-c, --concurrency <number>", "Parallel uploads count")
    .option("-x, --exclude <patterns...>", "Glob patterns to exclude")
    .option("-f, --config <path>", "Path to JSON config file", "s3-upload-site.json")
    .option("--create", "Create the bucket if it does not exist (CLI only)")
    .parse(process.argv);

const cliOptions = program.opts();

// 2. Load Configuration (Priority: CLI > JSON > .env > Defaults)
const loadConfig = () => {
    let jsonConfig = {};
    
    // Only load JSON if the user EXPLICITLY requested it via --config
    if (cliOptions.config && cliOptions.config !== 's3-upload-site.json') {
        const configPath = path.resolve(process.cwd(), cliOptions.config);
        if (fs.existsSync(configPath)) {
            try {
                jsonConfig = JSON.parse(fs.readFileSync(configPath, "utf8"));
                console.log(`\x1b[34mℹ️ Loaded configuration from ${cliOptions.config}\x1b[0m`);
            } catch (err) {
                console.error(`\x1b[31m❌ Error: Failed to parse config file: ${err.message}\x1b[0m`);
                process.exit(1);
            }
        } else {
            console.error(`\x1b[31m❌ Error: Configuration file not found: ${cliOptions.config}\x1b[0m`);
            process.exit(1);
        }
    }

    return {
        source: cliOptions.source || jsonConfig.source || null,
        bucket: cliOptions.bucket || jsonConfig.bucket || null,
        mode: cliOptions.mode || jsonConfig.mode || "website",
        aws: cliOptions.aws || jsonConfig.aws || false,
        // Strict Destination Logic:
        // 1. If --aws is passed, we go to real AWS (null endpoint)
        // 2. Otherwise, use CLI endpoint, then JSON endpoint, then default to LocalStack
        endpoint: (cliOptions.aws || jsonConfig.aws) 
            ? null 
            : (cliOptions.endpoint || jsonConfig.endpoint || "http://localhost:4566"),
        region: cliOptions.region || jsonConfig.region || "us-east-1",
        key: cliOptions.key || process.env.S3_ACCESS_KEY || jsonConfig.key || null,
        secret: cliOptions.secret || process.env.S3_SECRET_KEY || jsonConfig.secret || null,
        concurrency: parseInt(cliOptions.concurrency || jsonConfig.concurrency || "10"),
        exclude: [...(jsonConfig.exclude || []), ...(cliOptions.exclude || [])]
    };
};

const config = loadConfig();

// Validate required fields
if (!config.source || !config.bucket) {
    console.error("\x1b[31m❌ Error: Missing required parameters (source and bucket).\x1b[0m");
    console.log("Usage: s3-up --source ./www --bucket my-bucket");
    process.exit(1);
}

// 3. Configure S3 Client (Native Credential Chain Support)
const clientConfig = {
    region: config.region,
    forcePathStyle: true,
};

if (config.endpoint) clientConfig.endpoint = config.endpoint;

// Credential Logic:
if (config.key && config.secret) {
    // Priority 1: Explicit keys (CLI/Env/JSON)
    clientConfig.credentials = {
        accessKeyId: config.key,
        secretAccessKey: config.secret,
    };
} else if (!config.aws) {
    // Priority 2: Local Mode Fallback
    // Automatically use LocalStack defaults if not in --aws mode
    clientConfig.credentials = {
        accessKeyId: "test",
        secretAccessKey: "test",
    };
} 
// Priority 3: AWS Mode Chain
// If --aws is used but no keys provided, we OMIT credentials so the SDK
// automatically uses IAM Roles, Profiles, or Environment variables.

const s3Client = new S3Client(clientConfig);

const ensureBucketExists = async (bucketName) => {
    console.log(`\x1b[36m🔍 Checking if bucket '${bucketName}' exists...\x1b[0m`);
    try {
        await s3Client.send(new HeadBucketCommand({ Bucket: bucketName }));
        console.log(`\x1b[32m✅ Bucket '${bucketName}' already exists.\x1b[0m`);
    } catch (err) {
        if (err.name === "NotFound" || err.$metadata?.httpStatusCode === 404) {
            console.log(`\x1b[33m✨ Bucket '${bucketName}' not found. Creating it...\x1b[0m`);
            try {
                await s3Client.send(new CreateBucketCommand({ Bucket: bucketName }));
                console.log(`\x1b[32m✅ Bucket '${bucketName}' created successfully.\x1b[0m`);
            } catch (createErr) {
                console.error(`\x1b[31m❌ Failed to create bucket: ${createErr.message}\x1b[0m`);
                process.exit(1);
            }
        } else {
            console.error(`\x1b[31m❌ Error checking bucket: ${err.message}\x1b[0m`);
            process.exit(1);
        }
    }
};

const configureWebsite = async (bucketName) => {
    console.log(`\x1b[36m🔧 Configuring bucket '${bucketName}' for static website hosting...\x1b[0m`);
    try {
        await s3Client.send(
            new PutBucketWebsiteCommand({
                Bucket: bucketName,
                WebsiteConfiguration: {
                    IndexDocument: { Suffix: "index.html" },
                    ErrorDocument: { Key: "index.html" } 
                },
            })
        );
        console.log("\x1b[32m✅ Website hosting enabled.\x1b[0m");
    } catch (err) {
        console.error("\x1b[33m⚠️ Warning: Failed to configure website mode:\x1b[0m", err.message);
        if (config.endpoint && (config.endpoint.includes('localhost') || config.endpoint.includes('127.0.0.1'))) {
            console.error("\x1b[33m💡 TIP: Connection refused. Check if your LocalStack/MinIO Docker container is running at:\x1b[0m", config.endpoint);
        }
    }
};

const getFiles = (dir, baseDir, excludePatterns) => {
    const results = [];
    const list = fs.readdirSync(dir);
    list.forEach((file) => {
        const filePath = path.join(dir, file);
        const relativePath = path.relative(baseDir, filePath).replace(/\\/g, "/");
        
        // Check Exclusions
        const isExcluded = excludePatterns.some(pattern => minimatch(relativePath, pattern, { dot: true }));
        if (isExcluded) {
            return;
        }

        const stat = fs.statSync(filePath);
        if (stat && stat.isDirectory()) {
            results.push(...getFiles(filePath, baseDir, excludePatterns));
        } else {
            results.push(filePath);
        }
    });
    return results;
};

const syncFolder = async () => {
    const sourceDir = path.resolve(config.source);
    const bucketName = config.bucket;

    if (!fs.existsSync(sourceDir)) {
        console.error(`\x1b[31m❌ Error: Source path does not exist: ${sourceDir}\x1b[0m`);
        process.exit(1);
    }

    console.log(`\n\x1b[1m🚀 Deploying to ${config.endpoint || 'AWS S3'} [Mode: ${config.mode}]\x1b[0m`);

    if (cliOptions.create) {
        await ensureBucketExists(bucketName);
    }

    if (config.mode === "website") {
        await configureWebsite(bucketName);
    }

    const files = getFiles(sourceDir, sourceDir, config.exclude);
    const totalFiles = files.length;
    console.log(`\x1b[34m📂 Found ${totalFiles} files to sync (after exclusions)...\x1b[0m\n`);

    const queue = [...files];
    let completed = 0;

    const uploadWorker = async () => {
        while (queue.length > 0) {
            const filePath = queue.shift();
            const relativePath = path.relative(sourceDir, filePath).replace(/\\/g, "/");
            const contentType = mime.lookup(filePath) || "application/octet-stream";

            try {
                const upload = new Upload({
                    client: s3Client,
                    params: {
                        Bucket: bucketName,
                        Key: relativePath,
                        Body: fs.createReadStream(filePath),
                        ContentType: contentType,
                    },
                    queueSize: 4,
                    partSize: 5 * 1024 * 1024,
                });

                await upload.done();
                completed++;
                const progress = Math.round((completed / totalFiles) * 100);
                console.log(`[\x1b[32m${progress}%\x1b[0m] ✅ Synced: ${relativePath}`);
            } catch (err) {
                console.error(`\x1b[31m❌ Failed: ${relativePath} | Error: ${err.message}\x1b[0m`);
            }
        }
    };

    const workers = Array(Math.min(config.concurrency, queue.length))
        .fill(null)
        .map(() => uploadWorker());

    await Promise.all(workers);

    console.log(`\n\x1b[32m\x1b[1m✨ Deployment complete! ${completed}/${totalFiles} files synced successfully.\x1b[0m`);
};

syncFolder().catch(err => {
    console.error("\x1b[31m💥 Critical Error:\x1b[0m", err.message);
    
    // Enhanced Local Connection Error Handling
    if (config.endpoint && (config.endpoint.includes('localhost') || config.endpoint.includes('127.0.0.1'))) {
        if (err.code === 'ECONNREFUSED' || err.message.includes('ECONNREFUSED') || err.name === 'TimeoutError') {
            console.error("\x1b[33m\x1b[1m💡 TIP: Deployment failed because we couldn't connect to your local S3 provider.\x1b[0m");
            console.error(`\x1b[33m   Ensure that your LocalStack or MinIO container is running and healthy at ${config.endpoint}\x1b[0m\n`);
        }
    }
    
    process.exit(1);
});
