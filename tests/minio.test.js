const { S3Client, ListObjectsV2Command, CreateBucketCommand, DeleteBucketCommand, DeleteObjectsCommand } = require("@aws-sdk/client-s3");
const { exec } = require("child_process");
const path = require("path");

const endpoint = "http://localhost:9000";
const region = "us-east-1";
const bucketName = "test-bucket-minio";
const accessKeyId = "minioadmin";
const secretAccessKey = "minioadmin123";

const s3Client = new S3Client({
    endpoint,
    region,
    forcePathStyle: true,
    credentials: {
        accessKeyId,
        secretAccessKey,
    },
});

describe("MinIO Integration Test", () => {
    beforeAll(async () => {
        try {
            await s3Client.send(new CreateBucketCommand({ Bucket: bucketName }));
        } catch (err) {
            // Bucket might already exist
        }
    });

    afterAll(async () => {
        try {
            const list = await s3Client.send(new ListObjectsV2Command({ Bucket: bucketName }));
            if (list.Contents) {
                const deleteParams = {
                    Bucket: bucketName,
                    Delete: { Objects: list.Contents.map(obj => ({ Key: obj.Key })) }
                };
                await s3Client.send(new DeleteObjectsCommand(deleteParams));
            }
            await s3Client.send(new DeleteBucketCommand({ Bucket: bucketName }));
        } catch (err) {
            console.warn("Cleanup failed:", err.message);
        }
    });

    test("should upload files to MinIO", (done) => {
        const sourcePath = path.join(__dirname, "test-assets");
        // We pass credentials via environment variables as supported by index.js
        const env = { 
            ...process.env, 
            S3_ACCESS_KEY: accessKeyId, 
            S3_SECRET_KEY: secretAccessKey 
        };
        const cmd = `node --experimental-vm-modules src/index.js --source "${sourcePath}" --bucket ${bucketName} --endpoint ${endpoint}`;

        exec(cmd, { env }, async (error, stdout, stderr) => {
            if (error) {
                console.error(`exec error: ${error}`);
                return done(error);
            }

            try {
                const list = await s3Client.send(new ListObjectsV2Command({ Bucket: bucketName }));
                const keys = list.Contents.map(obj => obj.Key);
                
                expect(keys).toContain("index.html");
                expect(keys).toContain("style.css");
                done();
            } catch (err) {
                done(err);
            }
        });
    }, 30000); // 30s timeout
});
