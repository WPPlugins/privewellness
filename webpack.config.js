const path = require('path');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');

// Builds the self-contained calendar widget bundle (assets/dist/widget.js +
// widget.css) from assets/src. jQuery is externalised to WordPress's bundled
// copy, so the plugin enqueues 'jquery' as a dependency instead of shipping it.
module.exports = {
    mode: process.env.NODE_ENV === 'production' ? 'production' : 'development',
    entry: {
        widget: path.resolve(__dirname, 'assets/src/widget.js'),
    },
    output: {
        path: path.resolve(__dirname, 'assets/dist'),
        filename: '[name].js',
        clean: true,
        iife: true,
    },
    externals: {
        jquery: 'jQuery',
    },
    module: {
        rules: [
            {
                test: /\.[jt]sx?$/i,
                exclude: /node_modules/,
                use: {
                    loader: 'babel-loader',
                    options: {
                        presets: [['@babel/preset-env', {
                            useBuiltIns: false,
                            targets: { browsers: ['>0.5%', 'last 2 versions', 'not dead'] },
                        }]],
                        plugins: ['@babel/plugin-proposal-class-properties'],
                    },
                },
            },
            {
                test: /\.s?css$/i,
                use: [
                    MiniCssExtractPlugin.loader,
                    { loader: 'css-loader', options: { importLoaders: 1 } },
                    {
                        loader: 'sass-loader',
                        options: {
                            implementation: require('sass'),
                            sassOptions: { api: 'modern' },
                        },
                    },
                ],
            },
        ],
    },
    plugins: [
        new MiniCssExtractPlugin({ filename: '[name].css' }),
    ],
    resolve: {
        extensions: ['.js', '.json'],
    },
    optimization: {
        splitChunks: false,
        runtimeChunk: false,
    },
    devtool: false,
};
