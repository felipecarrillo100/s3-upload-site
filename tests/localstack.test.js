const { S3Client, ListObjectsV2Command, CreateBucketCommand, DeleteBucketCommand, DeleteObjectsCommand, HeadBucketCommand } = require("@aws-sdk/client-s3");
const { exec } = require("child_process");
const path = require("path");

const endpoint = "http://localhost:4566";
const region = "us-east-1";
const bucketName = "test-bucket-localstack";

const s3Client = new S3Client({
    endpoint,
    region,
    forcePathStyle: true,
    credentials: {
        accessKeyId: "test",
        secretAccessKey: "test",
    },
});

describe("LocalStack Integration Test", () => {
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

    test("should upload files to LocalStack", (done) => {
        const sourcePath = path.join(__dirname, "test-assets");
        const cmd = `node --experimental-vm-modules src/index.js --source "${sourcePath}" --bucket ${bucketName} --endpoint ${endpoint}`;

        exec(cmd, async (error, stdout, stderr) => {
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
    }, 30000);

    test("should create bucket if it doesn't exist when --create is used", (done) => {
        const newBucketName = "auto-created-bucket-" + Date.now();
        const sourcePath = path.join(__dirname, "test-assets");
        const cmd = `node --experimental-vm-modules src/index.js --source "${sourcePath}" --bucket ${newBucketName} --endpoint ${endpoint} --create`;

        exec(cmd, async (error, stdout, stderr) => {
            if (error) {
                console.error(`exec error: ${error}`);
                return done(error);
            }

            try {
                // Verify bucket exists
                await s3Client.send(new HeadBucketCommand({ Bucket: newBucketName }));
                
                // Cleanup the auto-created bucket
                const list = await s3Client.send(new ListObjectsV2Command({ Bucket: newBucketName }));
                if (list.Contents) {
                    await s3Client.send(new DeleteObjectsCommand({
                        Bucket: newBucketName,
                        Delete: { Objects: list.Contents.map(obj => ({ Key: obj.Key })) }
                    }));
                }
                await s3Client.send(new DeleteBucketCommand({ Bucket: newBucketName }));
                
                done();
            } catch (err) {
                done(err);
            }
        });
    }, 30000);
});
