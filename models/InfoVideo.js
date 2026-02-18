import mongoose from "mongoose";

const InfoVideoSchema = new mongoose.Schema(
    {
        key: {
            type: String,
            required: true,
            unique: true,
            trim: true,
            lowercase: true,
        },
        categoryKey: {
            type: String,
            required: true,
            index: true,
        },
        title: {
            type: String,
            required: true,
            trim: true,
        },
        subtitle: {
            type: String,
            trim: true,
            default: "",
        },
        thumbnailUrl: {
            type: String,
            trim: true,
            default: "",
        },
        urls: {
            en: { type: String, default: "" },
            hi: { type: String, default: "" },
            mr: { type: String, default: "" },
        },
        order: {
            type: Number,
            default: 0,
        },
        enabled: {
            type: Boolean,
            default: true,
        },
    },
    { timestamps: true }
);

export default mongoose.model("InfoVideo", InfoVideoSchema);
