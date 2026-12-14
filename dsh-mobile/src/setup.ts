// Install the Clipboard warning filter before UI modules load.
import { LogBox } from 'react-native';

LogBox.ignoreLogs(['Clipboard has been extracted']);
